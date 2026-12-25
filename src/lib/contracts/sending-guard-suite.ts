import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, WithTx } from '@/lib/pg/with-tx';
import { OUTBOX_STALE_MS } from '@/lib/signing-module/outbox';
import { CONTRACT_SENDING_SQLSTATE } from '../contract-sending';

// 送簽處理中不得改草稿（#1589，migration 0521）的測試本體。
// PGlite 版是 sending-guard.test.ts，真實 PostgreSQL 版是 sending-guard.pg.test.ts（另有並行的案例）。
// 這裡直接下 SQL，證明不靠應用程式的檢查也改不了。

export interface SendingGuardHarness {
  withTx: WithTx;
  createOrg(): Promise<string>;
  /** 當事人與一件草稿的租賃案件。 */
  createCase(orgId: string): Promise<{ caseId: string; partyId: string }>;
  close(): Promise<void>;
}

const FIELDS = { rent: 20000 };

export function describeSendingGuard(label: string, open: () => Promise<SendingGuardHarness>): void {
  describe(label, () => {
    let h: SendingGuardHarness;
    let org: string;
    let caseId: string;
    beforeAll(async () => {
      h = await open();
      org = await h.createOrg();
      ({ caseId } = await h.createCase(org));
    });
    afterAll(() => h?.close());

    const run = <T>(fn: (tx: OrgTx) => Promise<T>, orgId = org) => h.withTx({ kind: 'org', orgId }, fn);
    const sql = (text: string, params: unknown[] = []) => run((tx) => tx.query(text, params));
    const blocked = { code: CONTRACT_SENDING_SQLSTATE };

    async function newDraft(inCase = caseId): Promise<string> {
      const id = newUlid();
      await sql('INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, $4::jsonb)', [id, org, inCase, JSON.stringify(FIELDS)]);
      await sql('INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, $4)', [newUlid(), org, id, '123-456-7890']);
      return id;
    }
    /** 一列送簽的 outbox。ageMs 是距離現在多久沒有更新。 */
    const sending = (contractId: string, { status = 'sending', ageMs = 0, action = 'create_sign_task' } = {}) =>
      sql(
        `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, updated_at)
         VALUES ($1, $2, $3, 'contract', $4, $5, 1, now() - ($6::int * interval '1 millisecond'))`,
        [newUlid(), org, action, contractId, status, ageMs],
      );
    const rentOf = async (id: string) => (await run((tx) => tx.query<{ rent: number }>(`SELECT (fields ->> 'rent')::int AS rent FROM org.contracts WHERE id = $1`, [id]))).rows[0]?.rent;
    const changeRent = (id: string) => sql(`UPDATE org.contracts SET fields = jsonb_set(fields, '{rent}', '88000') WHERE id = $1`, [id]);

    it.each([
      ['契約欄位', `fields = jsonb_set(fields, '{rent}', '88000')`],
      ['簽名框', `signature_fields = '[{"id":"x"}]'::jsonb`],
      ['合約類型', `contract_type = 'sublease'`],
      ['簽署方式', `signing_method = 'paper'`],
      ['案件', `case_id = NULL`],
    ])('送簽處理中改%s：擋下，內容不變', async (_, change) => {
      const id = await newDraft();
      await sending(id);
      await expect(sql(`UPDATE org.contracts SET ${change} WHERE id = $1`, [id])).rejects.toMatchObject(blocked);
      expect(await rentOf(id)).toBe(FIELDS.rent);
    });

    it('送簽處理中不能刪草稿', async () => {
      const id = await newDraft();
      await sending(id);
      await expect(sql('DELETE FROM org.contracts WHERE id = $1', [id])).rejects.toMatchObject(blocked);
      expect(await rentOf(id)).toBe(FIELDS.rent);
    });

    it('送簽處理中不能新增、修改或刪除收款帳號', async () => {
      const id = await newDraft();
      await sending(id);
      await expect(sql(`UPDATE org.contract_payee_accounts SET account_number = '999-999' WHERE contract_id = $1`, [id])).rejects.toMatchObject(blocked);
      await expect(sql('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [id])).rejects.toMatchObject(blocked);
      const other = newUlid();
      await sql('INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, $2, $3::jsonb)', [other, org, JSON.stringify(FIELDS)]);
      await sending(other);
      await expect(sql('INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, $4)', [newUlid(), org, other, '123-4567'])).rejects.toMatchObject(blocked);
    });

    it('送簽處理中不能改案件的簽章席位，一般成員不受影響', async () => {
      const { caseId: seatCase, partyId } = await h.createCase(org);
      const id = await newDraft(seatCase);
      const seat = () =>
        sql(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, 'practitioner', $5, 'e', 'm')`, [newUlid(), org, seatCase, partyId, 'lease.test.practitioner']);
      await seat();
      await sending(id);
      await expect(sql('DELETE FROM org.case_members WHERE case_id = $1 AND slot IS NOT NULL', [seatCase])).rejects.toMatchObject(blocked);
      await sql(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), org, seatCase, partyId]);
      await sql(`UPDATE org.outbox SET status = 'failed' WHERE subject_id = $1`, [id]);
      await sql('DELETE FROM org.case_members WHERE case_id = $1 AND slot IS NOT NULL', [seatCase]);
      await sending(id);
      await expect(seat()).rejects.toMatchObject(blocked);
    });

    it('值相同的重寫、只改修改時間、離開草稿，照舊放行', async () => {
      const id = await newDraft();
      await sending(id);
      await sql('UPDATE org.contracts SET fields = $2::jsonb, updated_at = now() WHERE id = $1', [id, JSON.stringify(FIELDS)]);
      await sql(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [id]);
    });

    it('送簽結束（完成、失敗、待人工處理）之後草稿照常能改能刪', async () => {
      for (const status of ['done', 'failed', 'dead']) {
        const id = await newDraft();
        await sending(id, { status });
        await changeRent(id);
        expect(await rentOf(id)).toBe(88000);
        await sql('DELETE FROM org.contracts WHERE id = $1', [id]);
      }
    });

    it('別的合約、別的動作不受影響', async () => {
      const id = await newDraft();
      await sending(await newDraft());
      await sending(id, { action: 'void_sign_task' });
      await changeRent(id);
      expect(await rentOf(id)).toBe(88000);
    });

    it('中斷的期限和 OUTBOX_STALE_MS 相同：期限內擋下，超過之後放行，草稿不會永遠改不了', async () => {
      const fresh = await newDraft();
      await sending(fresh, { ageMs: OUTBOX_STALE_MS - 60_000 });
      await expect(changeRent(fresh)).rejects.toMatchObject(blocked);
      const stale = await newDraft();
      await sending(stale, { ageMs: OUTBOX_STALE_MS + 1000 });
      await changeRent(stale);
      expect(await rentOf(stale)).toBe(88000);
      await sql('DELETE FROM org.contracts WHERE id = $1', [stale]);
    });
  });
}
