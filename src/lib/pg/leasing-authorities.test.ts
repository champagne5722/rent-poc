import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPgliteMovableEnv } from '../movables/movable-test-env';
import { pgliteDriver } from './drivers';
import { describeConsentAfterCancelledMoveOut } from './leasing-authorities-suite';
import { asRole, asSeed, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 出租權源（#855 丙段，migration 0324，ADR-0013 決議 10、ADR-0026 決議 3 的 2026-12-18 修訂、ADR-0112 決議 5）。
// 寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的防線。

describe('org.leasing_authorities', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let owner: string;
  let practice: string;
  let unitId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    owner = newUlid();
    practice = newUlid();
    unitId = newUlid();
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '屋主'), ($2, '包租業者')`, [owner, practice]);
    });
    await inOrg(owner, (tx) => tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '出租權源測試地址']));
  });

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);

  async function addOwnership(orgId: string, primary = true): Promise<string> {
    const id = newUlid();
    await inOrg(orgId, (tx) =>
      tx.query(`INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, registered_at) VALUES ($1, $2, $3, 'ownership', $4, '2026-12-01T00:00:00Z')`, [
        id,
        orgId,
        unitId,
        primary,
      ]),
    );
    return id;
  }

  async function failure(fn: () => Promise<unknown>): Promise<{ code?: string; message?: string } | null> {
    try {
      await fn();
      return null;
    } catch (error) {
      return error as { code?: string; message?: string };
    }
  }

  describe('主要出租權源的唯一限制：同一租賃單位、同一出租人組織，有效的一筆', () => {
    it('同一個組織第二筆有效的主要出租權源被擋下', async () => {
      await addOwnership(practice);
      expect((await failure(() => addOwnership(practice)))?.code).toBe('23505');
    });

    it('代管與包租時屋主與業者的權源同時有效：不同組織各一筆都成立', async () => {
      await addOwnership(owner);
      await expect(addOwnership(practice)).resolves.toBeTruthy();
    });

    it('非主要的權源不受限制', async () => {
      await addOwnership(practice);
      await expect(addOwnership(practice, false)).resolves.toBeTruthy();
    });

    it('舊的失效之後才能新增第二筆主要的（P0-08 AC8）', async () => {
      const first = await addOwnership(practice);
      await inOrg(practice, (tx) =>
        tx.query(`UPDATE org.leasing_authorities SET status = 'lapsed', lapsed_at = '2026-12-02T00:00:00Z', lapse_reason = 'user' WHERE id = $1`, [first]),
      );
      await expect(addOwnership(practice)).resolves.toBeTruthy();
    });
  });

  describe('守門', () => {
    it('使用者新增的權源一律是待驗證，不得直接寫已驗證', async () => {
      const rejected = await failure(() =>
        inOrg(practice, (tx) =>
          tx.query(
            `INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, status, registered_at) VALUES ($1, $2, $3, 'ownership', true, 'verified', now())`,
            [newUlid(), practice, unitId],
          ),
        ),
      );
      expect(rejected?.code).toBe('42501');
    });

    it('應用程式不得把權源改成已驗證，也不得改種類與租賃單位', async () => {
      const id = await addOwnership(practice);
      expect((await failure(() => inOrg(practice, (tx) => tx.query(`UPDATE org.leasing_authorities SET status = 'verified' WHERE id = $1`, [id]))))?.code).toBe('42501');
      expect((await failure(() => inOrg(practice, (tx) => tx.query(`UPDATE org.leasing_authorities SET kind = 'authorization' WHERE id = $1`, [id]))))?.code).toBe('42501');
    });

    it('已失效的權源不得再改，權源不得刪除', async () => {
      const id = await addOwnership(practice);
      await inOrg(practice, (tx) =>
        tx.query(`UPDATE org.leasing_authorities SET status = 'lapsed', lapsed_at = '2026-12-02T00:00:00Z', lapse_reason = 'user' WHERE id = $1`, [id]),
      );
      expect((await failure(() => inOrg(practice, (tx) => tx.query(`UPDATE org.leasing_authorities SET is_primary = false WHERE id = $1`, [id]))))?.code).toBe('42501');
      expect((await failure(() => inOrg(practice, (tx) => tx.query(`DELETE FROM org.leasing_authorities WHERE id = $1`, [id]))))?.code).toBe('42501');
    });

    it('轉租同意必須來自已完成的附件二，不得手動新增', async () => {
      const rejected = await failure(() =>
        inOrg(practice, (tx) =>
          tx.query(
            `INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, registered_at) VALUES ($1, $2, $3, 'sublease_consent', true, now())`,
            [newUlid(), practice, unitId],
          ),
        ),
      );
      expect(rejected?.code).toBe('42501');
    });
  });

  describe('附件二完成時登錄轉租同意（ADR-0112 決議 5）', () => {
    const CREATED_AT = '2026-12-01T00:00:00Z';
    async function masterLeaseWithConsent(): Promise<{ caseId: string; documentId: string }> {
      const caseId = newUlid();
      const documentId = newUlid();
      // 案件與附件二建立在完成時間（2026-12-10）之前：文件的完成時間不得早於文件與案件的建立（#856，ADR-0115 補充 8）。
      // 資料庫時間 5 分鐘以外的建立時間只有種子的身分能寫
      await asSeed(db, () =>
        inOrg(practice, async (tx) => {
          await tx.query(
            `INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id, created_at, updated_at) VALUES ($1, $2, 'master_lease', 'signing', '包租案件', $3, $4, $4)`,
            [caseId, practice, unitId, CREATED_AT],
          );
          await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, created_at, updated_at) VALUES ($1, $2, $3, 'sublease_consent', $4, $4)`, [
            documentId,
            practice,
            caseId,
            CREATED_AT,
          ]);
          await tx.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
        }),
      );
      return { caseId, documentId };
    }

    const authorities = () =>
      inOrg(practice, (tx) =>
        tx
          .query<{ rental_unit_id: string; kind: string; is_primary: boolean; status: string; source_case_id: string; source_document_id: string; registered_at: string; lapsed_at: string | null; lapse_reason: string | null }>(
            `SELECT rental_unit_id, kind, is_primary, status, source_case_id, source_document_id,
                    to_char(registered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS registered_at,
                    to_char(lapsed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS lapsed_at, lapse_reason
               FROM org.leasing_authorities ORDER BY registered_at`,
          )
          .then((r) => r.rows),
      );

    it('完成時，包租案件的每個租賃單位各登錄一筆已驗證的轉租同意，時間是完成時間', async () => {
      const { caseId, documentId } = await masterLeaseWithConsent();
      await inOrg(practice, (tx) => tx.query(`UPDATE org.documents SET status = 'completed', completed_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [documentId]));
      expect(await authorities()).toEqual([
        {
          rental_unit_id: unitId,
          kind: 'sublease_consent',
          is_primary: true,
          status: 'verified',
          source_case_id: caseId,
          source_document_id: documentId,
          registered_at: '2026-12-10T03:00:00',
          lapsed_at: null,
          lapse_reason: null,
        },
      ]);
    });

    it('拒簽或撤回不登錄', async () => {
      const { documentId } = await masterLeaseWithConsent();
      await inOrg(practice, (tx) => tx.query(`UPDATE org.documents SET status = 'declined' WHERE id = $1`, [documentId]));
      expect(await authorities()).toEqual([]);
    });

    it('業者在這個單位已有有效的主要權源時，轉租同意登錄成非主要的', async () => {
      await addOwnership(practice);
      const { documentId } = await masterLeaseWithConsent();
      await inOrg(practice, (tx) => tx.query(`UPDATE org.documents SET status = 'completed', completed_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [documentId]));
      const consent = (await authorities()).find((a) => a.kind === 'sublease_consent');
      expect(consent?.is_primary).toBe(false);
    });

    it('包租案件離開生效中時，它的轉租同意在同一個交易失效，時間是案件的修改時間', async () => {
      const { caseId, documentId } = await masterLeaseWithConsent();
      // 案件的更新時間是測試用的固定日期：只有種子的身分能寫資料庫時間 5 分鐘以外的時間（#909，ADR-0115）
      await asSeed(db, () => inOrg(practice, async (tx) => {
        await tx.query(`UPDATE org.documents SET status = 'completed', completed_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [documentId]);
        await tx.query(`UPDATE org.cases SET state = 'active', updated_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [caseId]);
      }));
      await asSeed(db, () => inOrg(practice, (tx) => tx.query(`UPDATE org.cases SET state = 'move_out', updated_at = '2027-01-05T01:00:00Z' WHERE id = $1`, [caseId])));
      const [consent] = await authorities();
      expect(consent).toMatchObject({ status: 'lapsed', lapsed_at: '2027-01-05T01:00:00', lapse_reason: 'case_ended' });
    });

    it('附件二完成、契約書沒完成就放棄的包租案件，轉租同意同樣失效（不佔主要權源的名額）', async () => {
      const { caseId, documentId } = await masterLeaseWithConsent();
      await inOrg(practice, (tx) => tx.query(`UPDATE org.documents SET status = 'completed', completed_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [documentId]));
      await asSeed(db, () => inOrg(practice, (tx) => tx.query(`UPDATE org.cases SET state = 'aborted', updated_at = '2026-12-12T01:00:00Z' WHERE id = $1`, [caseId])));
      const [consent] = await authorities();
      expect(consent).toMatchObject({ status: 'lapsed', lapsed_at: '2026-12-12T01:00:00', lapse_reason: 'case_ended' });
      await expect(addOwnership(practice)).resolves.toBeTruthy();
    });

    it('轉租同意的有無由 org.sublease_consent_in_force 讀：只看呼叫者組織自己的包租案件', async () => {
      const { caseId, documentId } = await masterLeaseWithConsent();
      const inForce = (orgId: string) => inOrg(orgId, (tx) => tx.query<{ ok: boolean }>('SELECT org.sublease_consent_in_force($1) AS ok', [caseId]).then((r) => r.rows[0]!.ok));
      expect(await inForce(practice)).toBe(false);
      await inOrg(practice, (tx) => tx.query(`UPDATE org.documents SET status = 'completed', completed_at = '2026-12-10T03:00:00Z' WHERE id = $1`, [documentId]));
      expect(await inForce(practice)).toBe(true);
      expect(await inForce(owner)).toBe(false);
    });
  });
});

// 取消退租後重新登錄、守門與既有資料的補登。同一份測試在真實 PostgreSQL 執行：leasing-authorities.pg.test.ts
describeConsentAfterCancelledMoveOut('取消退租後的轉租同意（#1455）', openPgliteMovableEnv);
