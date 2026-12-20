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
});
