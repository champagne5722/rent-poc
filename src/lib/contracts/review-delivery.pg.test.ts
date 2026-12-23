import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '@/lib/pg/with-tx';
import { createProperty, parsePropertyInput } from '@/lib/properties';
import type { ContractFields } from '@/lib/types';
import { createContract, saveDraft, setReviewDelivery } from '.';

// 審閱期交付日的清空規則（#1071）：只在契約內容（fields）改動時清空，簽名框（signature_fields）改動不清。
// 法規依據：消費者保護法第 11 條之 1 第 1 項、住宅租賃定型化契約應記載事項第 1 點，審閱對象是契約條款內容。
// 只在有 TEST_DATABASE_URL 時執行。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('審閱期交付日的清空規則（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgId = newUlid();
  const partyId = newUlid();

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(
      `SET ROLE app_owner; INSERT INTO control.orgs (id, name) VALUES ('${orgId}', 'A');
       INSERT INTO control.parties (id, email, display_name) VALUES ('${partyId}', 'review-1071@example.com', 'x'); RESET ROLE`,
    );
  });
  afterAll(() => dbh.close());

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);

  const FIELDS = { landlordName: '林房東', rent: 28000 } as unknown as ContractFields;
  const SIG = [{ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.05 }];

  async function deliveredDraft(): Promise<string> {
    const parsed = parsePropertyInput({ name: '物件', address: '台北市大安區某路 1 號' });
    if (!parsed.ok) throw new Error(parsed.error);
    const propertyId = await inOrg((tx) => createProperty(tx, parsed.value));
    const id = await inOrg((tx) => createContract(tx, { property_id: propertyId, fields: FIELDS, signature_fields: SIG as never }));
    expect(await inOrg((tx) => setReviewDelivery(tx, id, '2026-01-01'))).toBe(true);
    return id;
  }

  const rowOf = (id: string) =>
    inOrg(async (tx) => {
      const { rows } = await tx.query<{ on: string | null; at: unknown; by: string | null }>(
        `SELECT to_char(review_delivered_on, 'YYYY-MM-DD') AS "on", review_delivered_at AS at, review_delivered_by_party_id AS by FROM org.contracts WHERE id = $1`,
        [id],
      );
      return rows[0];
    });

  it('只移動、新增、刪除簽名框：交付日、填寫時間、填寫的人都保留', async () => {
    const id = await deliveredDraft();
    const before = await rowOf(id);
    expect(before.on).toBe('2026-01-01');
    expect(before.by).toBe(partyId);

    const moved = [{ ...SIG[0], x: 0.5, y: 0.6 }];
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: FIELDS, signature_fields: moved as never }))).toBe(true);
    expect(await rowOf(id)).toEqual(before);

    const added = [...moved, { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.1, w: 0.1, h: 0.05 }];
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: FIELDS, signature_fields: added as never }))).toBe(true);
    expect(await rowOf(id)).toEqual(before);

    expect(await inOrg((tx) => saveDraft(tx, id, { fields: FIELDS, signature_fields: [] }))).toBe(true);
    expect(await rowOf(id)).toEqual(before);
  });

  it('契約內容（fields）改動：三個欄位一起清空', async () => {
    const id = await deliveredDraft();
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 30000 }, signature_fields: SIG as never }))).toBe(true);
    expect(await rowOf(id)).toEqual({ on: null, at: null, by: null });
  });

  it('內容與簽名框一起改：交付日清空', async () => {
    const id = await deliveredDraft();
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 31000 }, signature_fields: [] }))).toBe(true);
    expect(await rowOf(id)).toEqual({ on: null, at: null, by: null });
  });

  it('內容沒變的重存不清空', async () => {
    const id = await deliveredDraft();
    const before = await rowOf(id);
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: FIELDS, signature_fields: SIG as never }))).toBe(true);
    expect(await rowOf(id)).toEqual(before);
  });

  // #1312：記錄過交付日之後內容又改動，交付日不得早於最後一次改動的台北日期。還沒記錄過的草稿，改內容與填交付日都沒有下限。
  const taipeiToday = () => inOrg(async (tx) => (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d`)).rows[0].d);
  const changedOnOf = (id: string) =>
    inOrg(async (tx) => (await tx.query<{ d: string | null }>(`SELECT to_char(changed_after_delivery_on, 'YYYY-MM-DD') AS d FROM org.contracts WHERE id = $1`, [id])).rows[0].d);
  const yesterday = async () => {
    const [y, m, d] = (await taipeiToday()).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  };

  it('還沒記錄過交付日：先改幾次內容、再記建立日之前的交付日都可以，下限是 NULL', async () => {
    const parsed = parsePropertyInput({ name: '物件', address: '台北市大安區某路 2 號' });
    if (!parsed.ok) throw new Error(parsed.error);
    const propertyId = await inOrg((tx) => createProperty(tx, parsed.value));
    const id = await inOrg((tx) => createContract(tx, { property_id: propertyId, fields: FIELDS, signature_fields: SIG as never }));
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 29000 }, signature_fields: SIG as never }))).toBe(true);
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 29500 }, signature_fields: SIG as never }))).toBe(true);
    expect(await changedOnOf(id)).toBeNull();
    expect(await inOrg((tx) => setReviewDelivery(tx, id, '2026-01-01'))).toBe(true);
    expect((await rowOf(id)).on).toBe('2026-01-01');
    expect(await changedOnOf(id)).toBeNull();
  });

  it('清空之後、重新記錄之前再改內容：下限每次往後移到當天，不會因為交付日是空的就不設', async () => {
    const id = await deliveredDraft();
    await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 33000 }, signature_fields: SIG as never }));
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET changed_after_delivery_on = NULL WHERE id = $1`, [id])); // 請求傳的值丟掉，沒有效果
    expect(await changedOnOf(id)).toBe(await taipeiToday());
    await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 34000 }, signature_fields: SIG as never }));
    expect(await changedOnOf(id)).toBe(await taipeiToday());
    await expect(inOrg((tx) => setReviewDelivery(tx, id, '2026-01-01'))).rejects.toMatchObject({ code: '23514' });
  });

  it('不改內容就把有交付日的草稿清成空值：擋下（42501），不能當作繞過下限的方法；內容同時改動時才是正常的清空', async () => {
    const id = await deliveredDraft();
    await expect(inOrg((tx) => setReviewDelivery(tx, id, null))).rejects.toMatchObject({ code: '42501' });
    await expect(inOrg((tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = NULL WHERE id = $1`, [id]))).rejects.toMatchObject({ code: '42501' });
    expect((await rowOf(id)).on).toBe('2026-01-01');
    expect(await changedOnOf(id)).toBeNull();
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = NULL, fields = fields || '{"rent":5}'::jsonb WHERE id = $1`, [id]));
    expect(await rowOf(id)).toEqual({ on: null, at: null, by: null });
    expect(await changedOnOf(id)).toBe(await taipeiToday());
  });

  it('內容改動：改動日記成台北的今天，交付日清空；填回改動前的日期被擋下（23514），改動日當天通過', async () => {
    const id = await deliveredDraft();
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: { ...FIELDS, rent: 32000 }, signature_fields: SIG as never }))).toBe(true);
    const today = await taipeiToday();
    expect(await changedOnOf(id)).toBe(today);
    expect((await rowOf(id)).on).toBeNull();
    await expect(inOrg((tx) => setReviewDelivery(tx, id, '2026-01-01'))).rejects.toMatchObject({ code: '23514' });
    const before = await yesterday();
    await expect(inOrg((tx) => setReviewDelivery(tx, id, before))).rejects.toMatchObject({ code: '23514' });
    expect((await rowOf(id)).on).toBeNull();
    expect(await inOrg((tx) => setReviewDelivery(tx, id, today))).toBe(true);
    expect((await rowOf(id)).on).toBe(today);
  });

  it('只動簽名框與簽署方式、內容沒變的重存：改動日不變', async () => {
    const id = await deliveredDraft();
    const moved = [{ ...SIG[0], x: 0.7 }];
    expect(await inOrg((tx) => saveDraft(tx, id, { fields: FIELDS, signature_fields: moved as never }))).toBe(true);
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET signing_method = 'paper' WHERE id = $1`, [id]));
    expect(await changedOnOf(id)).toBeNull();
    expect((await rowOf(id)).on).toBe('2026-01-01');
  });

  it('請求傳的改動日一律丟掉：沒改內容時不變，改內容時以資料庫算的台北日期為準', async () => {
    const id = await deliveredDraft();
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET changed_after_delivery_on = '2000-01-01' WHERE id = $1`, [id]));
    expect(await changedOnOf(id)).toBeNull();
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET changed_after_delivery_on = '2000-01-01', fields = fields || '{"rent":1}'::jsonb WHERE id = $1`, [id]));
    expect(await changedOnOf(id)).toBe(await taipeiToday());
  });

  it('已送簽離開草稿之後：改動日不再變', async () => {
    const id = await deliveredDraft();
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET fields = fields || '{"rent":2}'::jsonb WHERE id = $1`, [id]));
    const changed = await changedOnOf(id);
    await inOrg((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [id]));
    expect(await changedOnOf(id)).toBe(changed);
  });
});
