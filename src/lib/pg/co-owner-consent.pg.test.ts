import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { consentEvaluationOf, evaluateConsent, type RawConsentEvaluation } from '../ownership/consent-threshold';
import { CONSENT_CASES, consentRows, expectedEvaluation } from '../ownership/consent-threshold-cases';
import { HALF, row, roster, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-226 資料段：共有人同意門檻在真實 PostgreSQL 上的行為（migration 0100_co_owner_consents）。
// PGlite 的 numeric 與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. 共用案例表在真實 PostgreSQL 的 numeric 運算下結果相同。
//   2. 真實 RLS 與角色下，內部函式 app_rw 不能執行，其他組織探測不到任何東西。
//   3. 其他共有人在不在平台上，屋主的回應逐位元相同。
//   4. 檢查與加入為共有人、所有權變更同時進行時，不丟錯、不死結。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;

describe.skipIf(!adminUrl)('共有人同意門檻（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 16);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙'), ($3, '丙'), ($4, '丁')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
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

  /** 組織 i 登錄鍵並送件。 */
  async function submitted(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [newUlid(), orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    const itemId = newUlid();
    const subId = newUlid();
    const { rows } = await asMember(i, (tx) =>
      tx.query<{ node_id: string }>('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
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
    return { itemId, nodeId: rows[0].node_id, anchorId, unitId };
  }

  const notice = () => ({ kind: 'property.verification_lapsed', title: '物件的所有權登記已變更', body: '平台已將這個物件的所有權登記標為已變更。', ids: Array.from({ length: 50 }, () => newUlid()) });

  /** 與審核台的流程相同：平台脈絡偵測，clear 才進登錄方的組織判定。回 verified、held 或其他結果。 */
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

  const check = (i: number, unitId: string) =>
    asMember(i, async (tx) => (await tx.query<{ r: Record<string, unknown> }>('SELECT registry.check_co_owner_consent($1) AS r', [unitId])).rows[0].r);

  it('共用案例表：真實 PostgreSQL 的 numeric 運算與 TypeScript 逐案相同', async () => {
    for (const c of CONSENT_CASES) {
      const rows = consentRows(c.shares).map((r) => ({ row_no: r.rowNo, holder_masked: r.holderMasked, share_num: r.shareNum, share_den: r.shareDen }));
      const { rows: out } = await dbh.owner.query<{ r: RawConsentEvaluation }>('SELECT registry.evaluate_consent($1::jsonb, $2, $3::integer[], $4) AS r', [JSON.stringify(rows), c.signer, c.covered ?? [], c.allRequired ?? false]);
      const fromDb = consentEvaluationOf(out[0].r);
      expect(fromDb, c.name).toEqual(expectedEvaluation(c));
      expect(fromDb, c.name).toEqual(evaluateConsent({ rows: consentRows(c.shares), signerRowNo: c.signer, coveredRowNos: c.covered ?? [], allRequired: c.allRequired }));
    }
  });

  it('內部函式 app_rw 不能執行，給送簽用的兩個函式 app_rw 能執行，PUBLIC 都不能', async () => {
    const { rows } = await dbh.owner.query<{ proname: string; rw: boolean; pub: boolean }>(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('consent_rule_met', 'consent_gap', 'evaluate_consent', 'co_owner_consent_basis', 'check_co_owner_consent', 'practice_co_owner_consent_met')`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.pub, r.proname).toBe(false);
      expect(r.rw, r.proname).toBe(['check_co_owner_consent', 'practice_co_owner_consent_met'].includes(r.proname));
    }
    await expect(asMember(0, (tx) => tx.query('SELECT registry.co_owner_consent_basis($1, $2, $3::integer[])', [orgs[0], newUlid(), [2]]))).rejects.toThrow(/permission denied/);
  });

  it('王先生與弟弟各 1/2：王先生出面未達門檻。弟弟加入前後，回應逐位元相同', async () => {
    const a = await submitted(0, '9301');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const before = await check(0, a.unitId);
    expect(before).toMatchObject({ status: 'evaluated', signer_row_no: 1, met: false, count_gap: 1, minimal_more: 1 });
    const b = await submitted(1, '9301');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    expect(JSON.stringify(await check(0, a.unitId))).toBe(JSON.stringify(before));
    expect(await check(1, b.unitId)).toMatchObject({ status: 'evaluated', signer_row_no: 2, met: false });

    // 同樣的所有權部，弟弟不在平台上的另一個物件：回應相同
    const y = await submitted(0, '9302');
    expect(await flow(0, y.itemId, twoHalves(1))).toBe('verified');
    expect(JSON.stringify(await check(0, y.unitId))).toBe(JSON.stringify(before));

    // 回應沒有任何編號
    const text = JSON.stringify(before);
    for (const id of [...orgs, a.nodeId, b.nodeId, a.anchorId, b.anchorId, a.unitId, b.unitId]) expect(text).not.toContain(id);
  });

  it('無關的組織、尚未核對的組織：得到與單位不存在相同的 not_applicable', async () => {
    const a = await submitted(0, '9303');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const pending = await submitted(2, '9304');
    const expected = JSON.stringify({ status: 'not_applicable' });
    expect(JSON.stringify(await check(2, a.unitId))).toBe(expected);
    expect(JSON.stringify(await check(2, newUlid()))).toBe(expected);
    expect(JSON.stringify(await check(2, pending.unitId))).toBe(expected);
    expect(JSON.stringify(await check(3, a.unitId))).toBe(expected);
  });

  it('弟弟賣給陳先生：用新的所有權部計算，弟弟的節點失效後回 not_applicable', async () => {
    const a = await submitted(0, '9305');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9305');
    expect(await flow(1, b.itemId, twoHalves(2, '2026-11-25'))).toBe('verified');
    const c = await submitted(2, '9305');
    const half = roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    expect(await flow(2, c.itemId, half)).toBe('verified');
    const wang = (await check(0, a.unitId)) as { status: string; signer_row_no: number; candidates: Array<{ holder_masked: string }> };
    expect(wang).toMatchObject({ status: 'evaluated', signer_row_no: 1, met: false });
    expect(wang.candidates.map((x) => x.holder_masked)).toEqual(['陳○生']);
    expect(await check(2, c.unitId)).toMatchObject({ status: 'evaluated', signer_row_no: 2, met: false });
    expect(JSON.stringify(await check(1, b.unitId))).toBe(JSON.stringify({ status: 'not_applicable' }));
  });

  it('檢查與加入為共有人同時進行：檢查不丟錯，結果只有加入前後兩種，而且逐位元相同', async () => {
    const a = await submitted(0, '9306');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9306');
    const expected = JSON.stringify(await check(0, a.unitId));
    const results = await Promise.all([flow(1, b.itemId, twoHalves(2)), ...Array.from({ length: 6 }, () => check(0, a.unitId))]);
    expect(results[0]).toBe('verified');
    for (const r of results.slice(1)) expect(JSON.stringify(r)).toBe(expected);
  });
});
