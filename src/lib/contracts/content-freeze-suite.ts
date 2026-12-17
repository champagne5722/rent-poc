import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, WithTx } from '@/lib/pg/with-tx';
import { commitTransition } from './repository';

// 已送簽的合約內容不得改寫（ADR-0006、ADR-0008、ADR-0111 決議 3、#461 定案 D3）的測試本體。
// PGlite 版是 content-freeze.test.ts，真實 PostgreSQL 版是 content-freeze.pg.test.ts。
// 這裡直接下 SQL，證明不靠 repository 的「只有草稿能寫」也改不了。

export interface ContentFreezeHarness {
  withTx: WithTx;
  createOrg(): Promise<string>;
  close(): Promise<void>;
}

const FIELDS = { rent: 20000, equipmentAnnex: [{ movableId: '01JAAAAAAAAAAAAAAAAAAAAAAA', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }] };
const SIGNATURE_FIELDS = [{ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }];
const SENT_STATUSES = ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord', 'completed', 'declined', 'voided'] as const;

export function describeContentFreeze(label: string, open: () => Promise<ContentFreezeHarness>): void {
  describe(label, () => {
    let h: ContentFreezeHarness;
    let org: string;
    beforeAll(async () => {
      h = await open();
      org = await h.createOrg();
    });
    afterAll(() => h.close());

    const run = <T>(fn: (tx: OrgTx) => Promise<T>) => h.withTx({ kind: 'org', orgId: org }, fn);
    const sql = (text: string, params: unknown[] = []) => run((tx) => tx.query(text, params));

    /** 建一份草稿，再照正式的順序改成指定的狀態。 */
    async function contractIn(status: string): Promise<string> {
      const id = newUlid();
      await sql('INSERT INTO org.contracts (id, org_id, fields, signature_fields) VALUES ($1, $2, $3::jsonb, $4::jsonb)', [
        id,
        org,
        JSON.stringify(FIELDS),
        JSON.stringify(SIGNATURE_FIELDS),
      ]);
      if (status !== 'draft') await sql('UPDATE org.contracts SET status = $2 WHERE id = $1', [id, status]);
      return id;
    }
    const contentOf = async (id: string) =>
      (await run((tx) => tx.query<{ status: string; fields: unknown; signature_fields: unknown }>('SELECT status, fields, signature_fields FROM org.contracts WHERE id = $1', [id])))
        .rows[0];

    it.each(SENT_STATUSES)('%s 的合約：欄位、簽署區域、合約類型與物件都改不了，內容不變', async (status) => {
      const id = await contractIn(status);
      for (const change of [
        `fields = jsonb_set(fields, '{rent}', '1')`,
        `fields = jsonb_set(fields, '{equipmentAnnex,0,movableId}', '"01JBBBBBBBBBBBBBBBBBBBBBBB"')`,
        `signature_fields = '[]'::jsonb`,
        `contract_type = 'sublease'`,
        `derived_from = NULL, fields = '{}'::jsonb`,
      ]) {
        await expect(sql(`UPDATE org.contracts SET ${change} WHERE id = $1`, [id])).rejects.toThrow(/已送簽的合約內容不得改寫/);
      }
      expect(await contentOf(id)).toEqual({ status, fields: FIELDS, signature_fields: SIGNATURE_FIELDS });
    });

    it('簽署回寫照常：狀態往下走、記拒簽原因與時間都能寫，內容不變', async () => {
      const id = await contractIn('draft');
      await run((tx) => commitTransition(tx, id, { status: 'awaiting_tenant', event: { type: 'sent', actor: 'landlord' } }));
      await run((tx) => commitTransition(tx, id, { status: 'awaiting_landlord', event: { type: 'signer_signed', actor: 'party_b' } }));
      await run((tx) => commitTransition(tx, id, { status: 'completed', event: { type: 'completed', actor: 'system' } }));
      const declined = await contractIn('awaiting_tenant');
      await run((tx) => commitTransition(tx, declined, { status: 'declined', event: { type: 'declined', actor: 'party_b' }, declinedReason: '租金不符' }));
      expect(await contentOf(id)).toEqual({ status: 'completed', fields: FIELDS, signature_fields: SIGNATURE_FIELDS });
      expect((await contentOf(declined)).status).toBe('declined');
    });

    it('內容相同的重寫不算改寫', async () => {
      const id = await contractIn('completed');
      await sql('UPDATE org.contracts SET fields = $2::jsonb, updated_at = now() WHERE id = $1', [id, JSON.stringify(FIELDS)]);
      expect((await contentOf(id)).fields).toEqual(FIELDS);
    });

    it('草稿照常能改', async () => {
      const id = await contractIn('draft');
      await sql(`UPDATE org.contracts SET fields = jsonb_set(fields, '{rent}', '1') WHERE id = $1`, [id]);
      expect((await contentOf(id)).fields).toMatchObject({ rent: 1 });
    });

    it('送簽之後不能退回草稿再改，也不能刪除', async () => {
      for (const status of SENT_STATUSES) {
        const id = await contractIn(status);
        await expect(sql(`UPDATE org.contracts SET status = 'draft' WHERE id = $1`, [id])).rejects.toThrow(/已送簽的合約不得退回草稿/);
        await expect(sql('DELETE FROM org.contracts WHERE id = $1', [id])).rejects.toThrow(/已送簽的合約不得刪除/);
      }
    });
  });
}
