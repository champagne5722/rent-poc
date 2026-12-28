import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-212 資料段二：代管業者代屋主操作與清單的凍結，在真實 PostgreSQL 上驗證（migration 0085_request_grants_and_cases）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. registry.on_behalf_mandate 在 FORCE RLS 的定義者身分下讀 org.cases、org.contracts、org.contract_mandate_items，回得出委託範圍，
//      結束、別人、不存在都是零列。
//   2. 申請完成之後，清單與案件的目前合約凍結（42501）。
//   3. 業者能改自己建的分租單位列的內容欄位，來源欄位不能改。
//   4. registry.notify_mandate_ended 只寫屋主組織，同一個案件只通知一次。
//   5. registry.notify_mandator_fill_contact（#252，migration 0085_request_grants_and_cases）：同一個案件只通知一次（唯一鍵，兩個交易同時呼叫也只有一則），代辦申請不通知。
//   6. 委託人的電子通知同意（#1321，migration 0462_mandator_notice_choice）：業者寫不進委託人的選擇（42501），委託人本人寫的由資料庫記錄選的人與時間；
//      屋主讀過通知還沒處理時，業者能再通知一次。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(!adminUrl)('代管業者代屋主操作（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const practiceOrg = newUlid();
  const rivalOrg = newUlid();
  const ownerOrg = newUlid();
  const practiceParty = newUlid();
  const rivalParty = newUlid();
  const ownerParty = newUlid();
  const entityId = newUlid();
  const managerEmployment = newUlid();
  const now = new Date();

  const as = <T>(orgId: string, partyId: string, fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId, partyId }, fn as never) as Promise<T>;
  const asPractice = <T>(fn: Parameters<WithTx>[1]) => as<T>(practiceOrg, practiceParty, fn);
  const asRival = <T>(fn: Parameters<WithTx>[1]) => as<T>(rivalOrg, rivalParty, fn);
  const asOwner = <T>(fn: Parameters<WithTx>[1]) => as<T>(ownerOrg, ownerParty, fn);

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲業者'), ($2, '王先生'), ($3, '乙業者')`, [practiceOrg, ownerOrg, rivalOrg]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'p-ob@example.com', 'p'), ($2, 'o-ob@example.com', '王大明'), ($3, 'r-ob@example.com', 'r')`, [practiceParty, ownerParty, rivalParty]);
    for (const [orgId, partyId] of [[practiceOrg, practiceParty], [ownerOrg, ownerParty], [rivalOrg, rivalParty]]) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, userId]);
    }
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
    await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified'), ($3, $2, 'master_lease', 'verified')`, [newUlid(), entityId, newUlid()]);
    const managerParty = newUlid();
    const practitioner = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'm-ob@example.com', 'm')`, [managerParty]);
    await dbh.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', '100003', 'rental_housing_manager:112:內授營:100003', '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, managerParty],
    );
    await dbh.owner.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, 'rental_housing_manager:112:內授營:100003', 'rental_housing_manager', $3, 'verified', '2026-01-01')`,
      [managerEmployment, practitioner, entityId],
    );
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const failure = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
    return null;
  };

  async function establishedUnit(): Promise<{ unitId: string; anchorId: string }> {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asOwner(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note) VALUES ($1, $2, $3, $4, $5, $6)', [newUlid(), ownerOrg, unitId, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註']);
    });
    await keyAndEstablishPg(dbh.owner, withTx, ownerOrg, anchorId);
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [anchorId, ownerOrg]);
    await dbh.owner.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       SELECT $1, $2, a.id, a.city_code, a.town_code, a.section_code, a.building_no, coalesce(a.sub_no, '') FROM registry.anchors a WHERE a.id = $3`,
      [rows[0].id, ownerOrg, anchorId],
    );
    return { unitId, anchorId };
  }

  /** 已接受的委託管理申請，含一個已成立的單位。 */
  async function acceptedRequest() {
    const unit = await establishedUnit();
    const id = newUlid();
    await dbh.owner.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at, submitted_by_party_id,
          principal_notice_version, principal_notice_at)
       VALUES ($1, 'management', $2, $3, $4, $5, 'pending_practice', $6, $7, $8, $6, $9, $10, 1, $9)`,
      [id, practiceOrg, entityId, practiceParty, hash(id), new Date(now.getTime() - 7_200_000), new Date(now.getTime() + 86_400_000), ownerOrg, new Date(now.getTime() - 3_600_000), ownerParty],
    );
    await dbh.owner.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, unit.unitId]);
    const accepted = await asPractice<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.accept_mandate_request($1, $2, $3, $4)', [id, managerEmployment, newUlid(), now]));
    expect(accepted.rows[0].outcome).toBe('accepted');
    return { unit, id };
  }

  /** 委託管理案件（草稿合約，清單有這個單位）與代管的租賃案件。尚未完成。 */
  async function seedMandate(scopes: string[]) {
    const { unit, id: requestId } = await acceptedRequest();
    const mandateCase = newUlid();
    const contractId = newUlid();
    const leaseCase = newUlid();
    await asPractice(async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, case_kind, title, rental_unit_id, source_request_id) VALUES ($1, $2, 'draft', 'management', '委託管理', $3, $4)`,
        [mandateCase, practiceOrg, unit.unitId, requestId],
      );
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb, $3)`, [contractId, practiceOrg, mandateCase]);
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 0, $4, '物件', '地址', $5::jsonb, $6)`,
        [newUlid(), practiceOrg, contractId, newUlid(), JSON.stringify(scopes), unit.unitId],
      );
      await tx.query(ATTACH_CONTRACT_SQL, [mandateCase, contractId]);
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title, rental_unit_id, source_request_id) VALUES ($1, $2, 'draft', 'lease', 'managed', '租賃', $3, $4)`,
        [leaseCase, practiceOrg, unit.unitId, requestId],
      );
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), practiceOrg, mandateCase, ownerParty]);
    });
    return { unit, requestId, mandateCase, contractId, leaseCase };
  }

  /** 合約完成、案件生效、申請完成。順序與正式流程一致。 */
  async function complete(m: { mandateCase: string; contractId: string; requestId: string }) {
    await asPractice(async (tx) => {
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [m.contractId]);
      await tx.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [m.mandateCase]);
    });
    await dbh.owner.query(`UPDATE registry.mandate_requests SET status = 'completed', contract_sent_at = coalesce(contract_sent_at, now()) WHERE id = $1`, [m.requestId]);
  }

  const scopesOf = (who: typeof asPractice, caseId: string) =>
    who<string[][]>(async (tx) => ((await tx.query('SELECT scopes FROM registry.on_behalf_mandate($1)', [caseId])) as { rows: Array<{ scopes: string[] }> }).rows.map((r) => r.scopes));

  it('委託生效：回委託範圍；結束、別人與不存在都是零列', async () => {
    const m = await seedMandate(['repair', 'handover']);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([]);
    await complete(m);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['handover', 'repair']]);
    expect(await scopesOf(asRival, m.leaseCase)).toEqual([]);
    expect(await scopesOf(asOwner, m.leaseCase)).toEqual([]);
    expect(await scopesOf(asPractice, newUlid())).toEqual([]);
    expect(await scopesOf(asPractice, m.mandateCase)).toEqual([]);
    await asPractice((tx) => tx.query(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [m.mandateCase]));
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([]);
  });

  it('申請完成之後清單與案件的目前合約凍結：改範圍、換合約、改合約狀態都沒用', async () => {
    const m = await seedMandate(['repair']);
    await complete(m);
    const code = (sql: string, params: unknown[]) => failure(() => asPractice((tx) => tx.query(sql, params)));
    expect(await code(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection"]'::jsonb WHERE contract_id = $1`, [m.contractId])).toBe('42501');
    expect(await code('DELETE FROM org.contract_mandate_items WHERE contract_id = $1', [m.contractId])).toBe('42501');
    expect(await code('DELETE FROM org.case_documents WHERE case_id = $1', [m.mandateCase])).toBe('42501');
    expect(await code(`UPDATE org.contracts SET status = 'draft' WHERE id = $1`, [m.contractId])).toBe('42501');
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [m.contractId]));
    expect(await code(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection"]'::jsonb WHERE contract_id = $1`, [m.contractId])).toBe('42501');
    // 快照不受影響：委託範圍仍是完成當時的
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['repair']]);
  });

  it('notify_mandate_ended：寫進屋主組織，同一個案件只通知一次，別人呼叫不寫', async () => {
    const m = await seedMandate(['repair']);
    await complete(m);
    const notify = (who: typeof asPractice, caseId: string) =>
      who<string>(async (tx) => ((await tx.query('SELECT outcome FROM registry.notify_mandate_ended($1, $2)', [caseId, newUlid()])) as { rows: Array<{ outcome: string }> }).rows[0].outcome);
    expect(await notify(asPractice, m.mandateCase)).toBe('not_ended');
    // 底下的租賃案件先結案：還有進行中的租約時，委託一結束就換手，屋主收到的是 mandate.handed_over，這一則不再寫（#1594）
    await asPractice((tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [m.leaseCase]));
    await asPractice((tx) => tx.query(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [m.mandateCase]));
    expect(await notify(asRival, m.mandateCase)).toBe('not_found');
    expect(await notify(asOwner, m.mandateCase)).toBe('not_found');
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    const notices = await asOwner<Array<{ recipient_party_id: string; link_path: string }>>(
      async (tx) => ((await tx.query(`SELECT recipient_party_id, link_path FROM org.notifications WHERE kind = 'mandate.ended'`)) as { rows: Array<{ recipient_party_id: string; link_path: string }> }).rows,
    );
    expect(notices).toEqual([{ recipient_party_id: ownerParty, link_path: `/owner/cases/${m.mandateCase}` }]);
  });

  it('notify_mandator_fill_contact：寫進屋主組織，同時呼叫兩次只有一則，代辦申請與別人呼叫不寫', async () => {
    const m = await seedMandate(['repair']);
    const notify = (who: typeof asPractice, caseId: string) =>
      who<string>(async (tx) => ((await tx.query('SELECT outcome FROM registry.notify_mandator_fill_contact($1, $2)', [caseId, newUlid()])) as { rows: Array<{ outcome: string }> }).rows[0].outcome);
    const notices = () =>
      asOwner<Array<{ recipient_party_id: string; link_path: string; title: string }>>(
        async (tx) => ((await tx.query(`SELECT recipient_party_id, link_path, title FROM org.notifications WHERE kind = 'mandate.fill_contact'`)) as { rows: Array<{ recipient_party_id: string; link_path: string; title: string }> }).rows,
      );
    expect(await notify(asRival, m.mandateCase)).toBe('not_found');
    expect(await notify(asOwner, m.mandateCase)).toBe('not_found');
    // 同時呼叫：唯一鍵讓其中一個什麼都不寫
    const outcomes = await Promise.all([notify(asPractice, m.mandateCase), notify(asPractice, m.mandateCase), notify(asPractice, m.mandateCase)]);
    expect(outcomes.filter((o) => o === 'notified')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'already_notified')).toHaveLength(2);
    expect(await notices()).toEqual([{ recipient_party_id: ownerParty, link_path: `/owner/cases/${m.mandateCase}`, title: '請填寫委託人資料' }]);
    // 代辦申請：不通知
    const proxy = await seedMandate(['repair']);
    await dbh.owner.query(`UPDATE registry.mandate_requests SET proxy_owner = '{"name":"陳先生"}'::jsonb WHERE id = $1`, [proxy.requestId]);
    expect(await notify(asPractice, proxy.mandateCase)).toBe('proxy_owner');
    expect(await notices()).toHaveLength(1);
  });

  it('業者修改自己建的分租單位列：名稱能改，來源欄位不能改', async () => {
    const { unit, id: requestId } = await acceptedRequest();
    const sublet = await asPractice<{ unitId: string; propertyId: string }>(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, unitId, '301']);
      const propertyId = newUlid();
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '分租 301', '某地址')`, [propertyId, practiceOrg, unitId]);
      return { unitId, propertyId };
    });
    expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.properties SET name = '改' WHERE id = $1`, [sublet.propertyId])))).toBeNull();
    const row = (await dbh.owner.query<{ name: string; source_request_id: string }>('SELECT name, source_request_id FROM org.properties WHERE id = $1', [sublet.propertyId])).rows[0];
    expect(row).toEqual({ name: '改', source_request_id: requestId });
    expect(await failure(() => asPractice((tx) => tx.query('UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [sublet.propertyId])))).toBe('42501');
    // 改指向別的單位：先被 properties_a_origin_guard 擋下（23503），不是自己建的單位
    expect(['42501', '23503']).toContain(await failure(() => asPractice((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [sublet.propertyId, unit.unitId]))));
    // 接受時為申請含的單位建的來源列仍然不能改
    const sourceRow = (await dbh.owner.query<{ id: string }>('SELECT id FROM org.properties WHERE source_request_id = $1 AND rental_unit_id = $2', [requestId, unit.unitId])).rows[0];
    expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.properties SET name = '改' WHERE id = $1`, [sourceRow.id])))).toBe('42501');
  });

  describe('委託人的電子通知同意（#1321）', () => {
    const PATH = ['managementTerms', 'electronicNotice', 'mandator'];
    const CHOICE = { email: true, platform: false, textVersion: 1 };
    /** 委託人本人寫：和 withCaseMemberTx 一樣，先用 party 脈絡，再切到案件所在的組織。 */
    const asMandator = <T>(fn: Parameters<WithTx>[1]) =>
      withTx({ kind: 'party', partyId: ownerParty }, async (tx) => {
        await tx.query("SELECT set_config('app.org_id', $1, true)", [practiceOrg]);
        return (fn as (t: typeof tx) => Promise<T>)(tx);
      }) as Promise<T>;
    const setChoice = (value: unknown) => `UPDATE org.contracts SET fields = jsonb_set(jsonb_set(fields, '{managementTerms}', coalesce(fields -> 'managementTerms', '{}'::jsonb) || '{"electronicNotice":{}}'::jsonb), '{managementTerms,electronicNotice,mandator}', '${JSON.stringify(value)}'::jsonb) WHERE id = $1`;
    const stored = async (contractId: string) =>
      (await dbh.owner.query<{ v: Record<string, unknown> | null }>('SELECT fields #> $2 AS v FROM org.contracts WHERE id = $1', [contractId, PATH])).rows[0].v;

    it('業者寫不進委託人的選擇：寫入、改寫、拿掉都是 42501，值不變', async () => {
      const m = await seedMandate(['repair']);
      expect(await failure(() => asPractice((tx) => tx.query(setChoice(CHOICE), [m.contractId])))).toBe('42501');
      expect(await stored(m.contractId)).toBeNull();
      // 帶了選的人與時間也一樣
      expect(await failure(() => asPractice((tx) => tx.query(setChoice({ ...CHOICE, partyId: ownerParty, chosenAt: '2026-01-01T00:00:00Z' }), [m.contractId])))).toBe('42501');

      expect(await failure(() => asMandator((tx) => tx.query(setChoice(CHOICE), [m.contractId])))).toBeNull();
      const chosen = await stored(m.contractId);
      expect(await failure(() => asPractice((tx) => tx.query(setChoice({ ...CHOICE, email: false }), [m.contractId])))).toBe('42501');
      expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.contracts SET fields = fields #- $2 WHERE id = $1`, [m.contractId, PATH])))).toBe('42501');
      // 業者改別的欄位照常：委託人的選擇原樣留著
      expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.contracts SET fields = fields || '{"termStart":"2027-01-01"}'::jsonb WHERE id = $1`, [m.contractId])))).toBeNull();
      expect(await stored(m.contractId)).toEqual(chosen);
      // 別的業者看不到這份合約，寫不到
      await asRival((tx) => tx.query(setChoice(CHOICE), [m.contractId]));
      expect(await stored(m.contractId)).toEqual(chosen);
    });

    it('委託人本人寫：選的人與時間由資料庫寫，請求帶的丟掉；格式不合 22023', async () => {
      const m = await seedMandate(['repair']);
      await asMandator((tx) => tx.query(setChoice({ ...CHOICE, partyId: rivalParty, chosenAt: '1999-01-01T00:00:00Z' }), [m.contractId]));
      const value = await stored(m.contractId);
      expect(value).toMatchObject({ ...CHOICE, partyId: ownerParty });
      expect(String(value?.chosenAt)).not.toContain('1999');
      for (const bad of [{ email: 'yes', platform: false, textVersion: 1 }, { email: true, platform: false }, { email: true, platform: false, textVersion: 0 }]) {
        expect(await failure(() => asMandator((tx) => tx.query(setChoice(bad), [m.contractId])))).toBe('22023');
      }
    });

    it('新增的合約帶了選擇紀錄：拿掉，要委託人重新選；業者代勾的舊格式留著，業者能拿掉', async () => {
      const insert = (fields: unknown) =>
        asPractice<string>(async (tx) => {
          const id = newUlid();
          await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields) VALUES ($1, $2, 'management', $3::jsonb, '[]'::jsonb)`, [id, practiceOrg, JSON.stringify(fields)]);
          return id;
        });
      const copy = await insert({ managementTerms: { electronicNotice: { mandator: { ...CHOICE, partyId: ownerParty, chosenAt: '2026-01-01T00:00:00Z' } } } });
      expect(await stored(copy)).toBeNull();
      // 撤回後複製（derived_from）：原合約上同一筆紀錄帶過來；和原合約不同的拿掉
      const m = await seedMandate(['repair']);
      await asMandator((tx) => tx.query(setChoice(CHOICE), [m.contractId]));
      const original = await stored(m.contractId);
      const derive = (mandator: unknown) =>
        asPractice<string>(async (tx) => {
          const id = newUlid();
          await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id, derived_from) VALUES ($1, $2, 'management', $3::jsonb, '[]'::jsonb, $4, $5)`, [id, practiceOrg, JSON.stringify({ managementTerms: { electronicNotice: { mandator } } }), m.mandateCase, m.contractId]);
          return id;
        });
      expect(await stored(await derive(original))).toEqual(original);
      expect(await stored(await derive({ ...original, email: false }))).toBeNull();
      const legacy = await insert({ managementTerms: { electronicNotice: { mandator: { email: true, platform: true } } } });
      expect(await stored(legacy)).toEqual({ email: true, platform: true });
      expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.contracts SET fields = fields #- $2 WHERE id = $1`, [legacy, PATH])))).toBeNull();
      expect(await stored(legacy)).toBeNull();
    });

    it('通知：屋主讀過還沒處理，業者能再通知一次；還沒讀不重複；處理完不通知', async () => {
      const m = await seedMandate(['repair']);
      const notify = () => asPractice<string>(async (tx) => ((await tx.query('SELECT outcome FROM registry.notify_mandator_fill_contact($1, $2)', [m.mandateCase, newUlid()])) as { rows: Array<{ outcome: string }> }).rows[0].outcome);
      const kinds = () => asOwner<string[]>(async (tx) => ((await tx.query(`SELECT kind FROM org.notifications WHERE link_path = $1 ORDER BY id`, [`/owner/cases/${m.mandateCase}`])) as { rows: Array<{ kind: string }> }).rows.map((r) => r.kind));
      const readAll = () => asOwner((tx) => tx.query(`UPDATE org.notifications SET read_at = now(), read_by_party_id = $2 WHERE link_path = $1`, [`/owner/cases/${m.mandateCase}`, ownerParty]));
      expect(await notify()).toBe('notified');
      expect(await notify()).toBe('already_notified');
      await readAll();
      const again = await Promise.all([notify(), notify()]);
      expect(again.filter((o) => o === 'notified')).toHaveLength(1);
      expect(await kinds()).toEqual(['mandate.fill_contact', 'mandate.fill_contact_again']);
      // 三項填了、電子通知也選了（範本 v3 起）：不用再通知
      await readAll();
      await asMandator((tx) =>
        tx.query(`UPDATE org.contracts SET fields = fields || '{"templateVersion":6,"mandatorContact":{"registeredAddress":"a","mailingAddress":"b","phone":"0912"}}'::jsonb WHERE id = $1`, [m.contractId]),
      );
      expect(await notify()).toBe('notified');
      await readAll();
      await asMandator((tx) => tx.query(setChoice(CHOICE), [m.contractId]));
      expect(await notify()).toBe('not_needed');
    });
  });
});
