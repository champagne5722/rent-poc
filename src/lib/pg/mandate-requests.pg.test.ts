import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// 申請的併發與組織脈絡切換，在真實 PostgreSQL 上驗證（MIL-206）。PGlite 的案例在 mandate-requests-schema.test.ts。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
// 物件要先成立才能送出申請（MIL-224）。測試走正式的函式讓物件成立：登錄鍵、送謄本、營運者判定
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(!adminUrl)('申請（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const practiceOrg = newUlid();
  const ownerOrg = newUlid();
  const practiceParty = newUlid();
  const ownerParty = newUlid();
  const entityId = newUlid();
  const operatorId = newUlid();
  const now = new Date();
  let buildingSeq = 7100;

  const asPractice = <T>(fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn as never) as Promise<T>;
  const asOwner = <T>(fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, fn as never) as Promise<T>;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 6);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲業者'), ($2, '王先生')`, [practiceOrg, ownerOrg]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'p@example.com', 'p'), ($2, 'o@example.com', 'o')`, [practiceParty, ownerParty]);
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
    await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified')`, [newUlid(), entityId]);
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  /** 登錄、送謄本、營運者判定通過：物件成立，屋主自己的節點已核對。回傳租賃單位 ID 與錨點 ID。 */
  async function newUnit(established = true): Promise<string> {
    return (await newUnitWithAnchor(established)).unitId;
  }

  async function newUnitWithAnchor(established = true): Promise<{ unitId: string; anchorId: string }> {
    const anchorId = newUlid();
    const unitId = newUlid();
    buildingSeq += 1;
    await asOwner(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [newUlid(), ownerOrg, unitId, '物件', '某地址']);
    });
    if (!established) return { unitId, anchorId };
    await asOwner((tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, plain.cityCode, plain.townCode, plain.code, String(buildingSeq), newUlid()]));
    const itemId = newUlid();
    const subId = newUlid();
    await asOwner((tx) =>
      tx.query('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        anchorId,
        newUlid(),
        subId,
        itemId,
        '王大明',
        new Date('2026-11-09T00:00:00Z'),
        `org/${ownerOrg}/transcripts/${subId}.pdf`,
        'a'.repeat(64),
        'application/pdf',
        'x.pdf',
      ]),
    );
    const decided = await withTx({ kind: 'operator', operatorId, orgId: ownerOrg, ticketId: `desk:decide:${itemId}` }, (tx) =>
      tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4)', [itemId, '王○明', '相符', newUlid()]),
    );
    expect(decided.rows[0].outcome).toBe('verified');
    return { unitId, anchorId };
  }

  async function boundRequest(): Promise<string> {
    const id = newUlid();
    const code = `code-${id}`;
    await asPractice((tx) => tx.query('SELECT * FROM registry.create_mandate_request($1, $2, $3, NULL, $4)', [id, 'management', hash(code), now]));
    const claimed = await asOwner<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.claim_mandate_request($1, $2)', [hash(code), now]));
    expect(claimed.rows[0].outcome).toBe('claimed');
    return id;
  }

  const submit = (id: string, units: string[]) =>
    asOwner<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.submit_mandate_request($1, $2::text[], $3, $4)', [id, units, newUlid(), now]));

  it('兩份申請同時送出同一個租賃單位：只有一份成功，另一份被拒', async () => {
    const unit = await newUnit();
    const [a, b] = [await boundRequest(), await boundRequest()];
    const results = await Promise.all([submit(a, [unit]), submit(b, [unit])]);
    expect(results.map((r) => r.rows[0].outcome).sort()).toEqual(['submitted', 'units_occupied']);
  });

  it('送出時暫時切到業者組織寫通知，函式回來後脈絡切回屋主，通知只寫進業者的組織', async () => {
    const unit = await newUnit();
    const id = await boundRequest();
    const after = await asOwner<{ org: string; submitted: string }>(async (tx) => {
      const r = await tx.query<{ outcome: string }>('SELECT * FROM registry.submit_mandate_request($1, $2::text[], $3, $4)', [id, [unit], newUlid(), now]);
      const org = (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
      return { org, submitted: r.rows[0].outcome };
    });
    expect(after).toEqual({ org: ownerOrg, submitted: 'submitted' });
    const mine = await asOwner<{ rows: unknown[] }>((tx) => tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'request.submitted'`));
    expect(mine.rows).toEqual([]);
    const theirs = await asPractice<{ rows: Array<{ link_path: string }> }>((tx) => tx.query(`SELECT link_path FROM org.notifications WHERE kind = 'request.submitted' AND link_path = $1`, [`/requests/${id}`]));
    expect(theirs.rows).toHaveLength(1);
  });

  it('節點失效與送出同時發生：失效還沒提交時，送出等它提交，之後看到節點已失效，回 property_not_established（FOR SHARE 排隊，MIL-224）', async () => {
    const { unitId, anchorId } = await newUnitWithAnchor();
    const id = await boundRequest();
    await dbh.owner.query('BEGIN');
    try {
      await dbh.owner.query(`UPDATE org.ownership_nodes SET status = 'lapsed', status_changed_at = now(), updated_at = now() WHERE anchor_id = $1 AND status = 'verified'`, [anchorId]);
      const pending = submit(id, [unitId]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await dbh.owner.query('COMMIT');
      expect((await pending).rows[0].outcome).toBe('property_not_established');
    } catch (error) {
      await dbh.owner.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });

  it('物件還沒成立時送出被擋，兩份申請同時送出也一樣：沒有任何一份寫入租賃單位', async () => {
    const unit = await newUnit(false);
    const [a, b] = [await boundRequest(), await boundRequest()];
    const results = await Promise.all([submit(a, [unit]), submit(b, [unit])]);
    expect(results.map((r) => r.rows[0].outcome)).toEqual(['property_not_established', 'property_not_established']);
  });

  // #1521 第 4 項：代辦申請還沒代傳謄本時，直接呼叫函式重發或作廢連結都被拒；已作廢的不再作廢。
  it('代辦申請的連結：沒有謄本時重發與作廢回 no_transcript；有謄本後作廢一次，再作廢回 already_revoked', async () => {
    const userId = newUlid();
    await dbh.owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, practiceParty]);
    await dbh.owner.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, $2, u.id, 'admin' FROM control.users u WHERE u.party_id = $3
       ON CONFLICT DO NOTHING`,
      [newUlid(), practiceOrg, practiceParty],
    );
    const id = newUlid();
    const outcome = async (sql: string, params: unknown[]) =>
      (await asPractice<{ rows: Array<{ outcome: string }> }>((tx) => tx.query(sql, params))).rows[0].outcome;
    await asPractice((tx) =>
      tx.query(`SELECT * FROM registry.create_proxy_request($1, 'management', $2, '{"address":"某地址","anchor":{"key":{}}}'::jsonb, '王', $3)`, [id, hash(`proxy-${id}`), new Date()]),
    );
    const reissue = () => outcome('SELECT outcome FROM registry.reissue_proxy_link($1, $2, $3)', [id, hash(`again-${newUlid()}`), new Date()]);
    const revoke = () => outcome('SELECT outcome FROM registry.revoke_proxy_link($1, $2)', [id, new Date()]);
    expect(await reissue()).toBe('no_transcript');
    expect(await revoke()).toBe('no_transcript');
    expect((await dbh.owner.query('SELECT link_revoked_at FROM registry.mandate_requests WHERE id = $1', [id])).rows[0].link_revoked_at).toBeNull();

    await dbh.owner.query(`UPDATE registry.mandate_requests SET draft_transcript = '{"object_key":"x"}'::jsonb WHERE id = $1`, [id]);
    expect(await revoke()).toBe('revoked');
    expect(await revoke()).toBe('already_revoked');
    expect(await reissue()).toBe('reissued');
  });

  it('app_rw 在真實 PostgreSQL 上不能直接讀申請的表', async () => {
    await expect(asOwner((tx) => tx.query('SELECT * FROM registry.mandate_requests'))).rejects.toThrow(/permission denied/);
    await expect(asPractice((tx) => tx.query('SELECT * FROM registry.mandate_request_units'))).rejects.toThrow(/permission denied/);
  });
});
