import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CASE_MEMBER_RELATIONS, type CaseMemberRelation } from '../cases';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 點交證明在系統外完成的紀錄（MIL-254，migration 0110_inspections_and_repairs）：資料庫守門、只增不改、成員讀取。
// 連線是 PGlite 的 app_rw，RLS 與觸發器生效。滲透測試的通用案例在 rls-penetration.test.ts。
// 這張表開了出租人、承租人與共同承租人的成員讀取政策，所以不在 case-rls.test.ts 的通用矩陣，這裡有專屬案例。

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

type Variant = 'sublease' | 'master_lease' | 'managed' | 'self_managed';

describe('點交證明在系統外完成：資料庫守門與成員讀取', () => {
  let db: PGliteInterface;
  let withTx: WithTx;
  const host = newUlid();
  const other = newUlid();
  const partyOf = Object.fromEntries(CASE_MEMBER_RELATIONS.map((r) => [r, newUlid()])) as Record<CaseMemberRelation, string>;
  const outsider = newUlid();
  const recorder = newUlid();

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', () =>
      db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '主辦'), ($2, '其他')`, [host, other]),
    );
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      for (const [i, id] of [...Object.values(partyOf), outsider, recorder].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `p${i}@example.com`, `p${i}`]);
      }
      // 出租人（轉租與自管租賃）、受託人與包租案件的承租人是主辦組織自己的人：要是組織的成員，成員列才算數（migration 0610）
      for (const relation of ['lessor', 'mandatary', 'lessee'] as const) {
        const userId = newUlid();
        await tx.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyOf[relation]]);
        await tx.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), host, userId]);
      }
    });
  });

  const inHost = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: host }, fn);

  async function insertCase(tx: OrgTx, variant: Variant, state: string): Promise<string> {
    const caseId = newUlid();
    switch (variant) {
      case 'sublease':
        await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'sublease', '轉租')`, [caseId, host, state]);
        break;
      case 'master_lease':
        await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'master_lease', '包租')`, [caseId, host, state]);
        break;
      case 'managed':
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'managed', '代管')`, [caseId, host, state]);
        break;
      case 'self_managed':
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '自管')`, [caseId, host, state]);
        break;
    }
    return caseId;
  }

  /** 建案件、成員與一筆退租點交（預設已確認）。承租人與共同承租人都確認。 */
  async function seed(options: { variant?: Variant; state?: string; kind?: 'move_in' | 'move_out'; confirmed?: boolean } = {}) {
    const inspectionId = newUlid();
    const caseId = await inHost(async (tx) => {
      const id = await insertCase(tx, options.variant ?? 'sublease', options.state ?? 'move_out');
      for (const relation of CASE_MEMBER_RELATIONS) {
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), host, id, partyOf[relation], relation]);
      }
      await tx.query(
        `INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, $4, $5)`,
        [inspectionId, host, id, options.kind ?? 'move_out', recorder],
      );
      await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [inspectionId, recorder]);
      if (options.confirmed === false) return id;
      for (const relation of ['lessee', 'co_lessee'] as const) {
        await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyOf[relation]]); // 寫入者必須是承租人本人（0341）
        await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [
          newUlid(),
          host,
          id,
          inspectionId,
          partyOf[relation],
          relation,
        ]);
        await tx.query(`SELECT set_config('app.party_id', '', true)`);
      }
      await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [inspectionId]);
      return id;
    });
    return { caseId, inspectionId };
  }

  const defaults = { completedOn: '2026-01-01', note: '紙本已完成', recordedBy: recorder };
  async function record(
    caseId: string,
    inspectionId: string,
    overrides: Partial<{ completedOn: string; note: string; recordedBy: string; scanKey: string | null; scanType: string | null; sessionParty: string | null }> = {},
  ): Promise<void> {
    const o = { ...defaults, scanKey: null, scanType: null, sessionParty: recorder, ...overrides };
    await inHost(async (tx) => {
      if (o.sessionParty) await tx.query(`SELECT set_config('app.party_id', $1, true)`, [o.sessionParty]);
      await tx.query(
        `INSERT INTO org.inspection_external_completions
           (id, org_id, case_id, inspection_id, completed_on, note, scan_key, scan_sha256, scan_name, scan_content_type, recorded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          newUlid(),
          host,
          caseId,
          inspectionId,
          o.completedOn,
          o.note,
          o.scanKey,
          o.scanKey ? 'a'.repeat(64) : null,
          o.scanKey ? 'scan.pdf' : null,
          o.scanType ?? (o.scanKey ? 'application/pdf' : null),
          o.recordedBy,
        ],
      );
    });
  }

  const count = (caseId: string) =>
    inHost(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_external_completions WHERE case_id = $1`, [caseId])).rows[0].n);

  describe('寫入守門', () => {
    it.each(['sublease', 'master_lease', 'managed'] as const)('%s 案件在退租中、退租點交已確認：寫得進去', async (variant) => {
      const { caseId, inspectionId } = await seed({ variant });
      await record(caseId, inspectionId);
      expect(await count(caseId)).toBe(1);
    });

    it('附 PDF 掃描檔也寫得進去', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId, { scanKey: `org/${host}/inspection-completion/${newUlid()}.pdf` });
      expect(await count(caseId)).toBe(1);
    });

    it('租賃自管案件擋下', async () => {
      const { caseId, inspectionId } = await seed({ variant: 'self_managed' });
      await expect(record(caseId, inspectionId)).rejects.toThrow(/只有租賃代管、包租與轉租案件/);
    });

    it.each(['active', 'settling', 'closed'])('案件在 %s 擋下', async (state) => {
      const { caseId, inspectionId } = await seed({ state });
      await expect(record(caseId, inspectionId)).rejects.toThrow(/案件必須在退租中/);
    });

    it('入住點交擋下', async () => {
      const { caseId, inspectionId } = await seed({ kind: 'move_in' });
      await expect(record(caseId, inspectionId)).rejects.toThrow(/只有退租點交/);
    });

    it('退租點交還沒確認擋下', async () => {
      const { caseId, inspectionId } = await seed({ confirmed: false });
      await expect(record(caseId, inspectionId)).rejects.toThrow(/退租點交必須已確認/);
    });

    it('完成日期晚於台北日期的今天擋下，今天可以', async () => {
      const { caseId, inspectionId } = await seed();
      const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      await expect(record(caseId, inspectionId, { completedOn: tomorrow })).rejects.toThrow(/完成日期不得晚於今天/);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
      await record(caseId, inspectionId, { completedOn: today });
      expect(await count(caseId)).toBe(1);
    });

    it('記錄人不是目前請求的使用者擋下，沒有設定 app.party_id 也擋下', async () => {
      const { caseId, inspectionId } = await seed();
      await expect(record(caseId, inspectionId, { recordedBy: outsider })).rejects.toThrow(/記錄人必須是目前請求的使用者/);
      await expect(record(caseId, inspectionId, { sessionParty: null })).rejects.toThrow(/記錄人必須是目前請求的使用者/);
    });

    it('備註空白或超過 200 字擋下，剛好 200 字可以', async () => {
      const { caseId, inspectionId } = await seed();
      await expect(record(caseId, inspectionId, { note: '   ' })).rejects.toThrow(/check constraint/);
      await expect(record(caseId, inspectionId, { note: '字'.repeat(201) })).rejects.toThrow(/check constraint/);
      await record(caseId, inspectionId, { note: '字'.repeat(200) });
      expect(await count(caseId)).toBe(1);
    });

    it('掃描檔不是 PDF、key 不在這個組織的前綴下擋下', async () => {
      const { caseId, inspectionId } = await seed();
      await expect(record(caseId, inspectionId, { scanKey: `org/${host}/inspection-completion/${newUlid()}.png`, scanType: 'image/png' })).rejects.toThrow(/check constraint/);
      await expect(record(caseId, inspectionId, { scanKey: `org/${other}/inspection-completion/${newUlid()}.pdf` })).rejects.toThrow(/check constraint/);
      await expect(record(caseId, inspectionId, { scanKey: `org/${host}/settlement/${newUlid()}.pdf` })).rejects.toThrow(/check constraint/);
    });

    it('一筆點交紀錄只能記錄一次', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId);
      await expect(record(caseId, inspectionId)).rejects.toThrow(/duplicate key|unique/);
    });

    it('點交紀錄屬於別的案件：擋下', async () => {
      const a = await seed();
      const b = await seed();
      await expect(record(a.caseId, b.inspectionId)).rejects.toThrow(/點交紀錄不存在，或不是這個案件的/);
    });

    it('別的組織的案件寫不進來', async () => {
      const { caseId, inspectionId } = await seed();
      await expect(
        withTx({ kind: 'org', orgId: other }, async (tx) => {
          await tx.query(`SELECT set_config('app.party_id', $1, true)`, [recorder]);
          await tx.query(
            `INSERT INTO org.inspection_external_completions (id, org_id, case_id, inspection_id, completed_on, note, recorded_by_party_id)
             VALUES ($1, $2, $3, $4, '2026-01-01', '備註', $5)`,
            [newUlid(), other, caseId, inspectionId, recorder],
          );
        }),
      ).rejects.toThrow();
    });

    describe('線上的點交證明', () => {
      async function seedCertificate(inspectionId: string, caseId: string, state: 'generated' | 'signing' | 'completed' | 'lapsed'): Promise<string> {
        const id = newUlid();
        await inHost(async (tx) => {
          await tx.query(
            `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
             VALUES ($1, $2, $3, $4, 'move_out', '{"version":1}'::jsonb, $5, $6)`,
            [id, host, caseId, inspectionId, 'e'.repeat(64), recorder],
          );
          if (state === 'generated') return;
          if (state === 'lapsed') {
            await tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = 'discarded', lapsed_at = now() WHERE id = $1`, [id]);
            return;
          }
          await tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'handover_certificate.managed', rule_version = 3 WHERE id = $1`, [id]);
          if (state === 'completed') await tx.query(`UPDATE org.inspection_certificates SET state = 'completed', completed_at = now() WHERE id = $1`, [id]);
        });
        return id;
      }

      it.each(['signing', 'completed'] as const)('證明 %s：擋下', async (state) => {
        const { caseId, inspectionId } = await seed();
        await seedCertificate(inspectionId, caseId, state);
        await expect(record(caseId, inspectionId)).rejects.toThrow(/簽署中或已完成/);
      });

      it.each(['generated', 'lapsed'] as const)('證明 %s：不擋', async (state) => {
        const { caseId, inspectionId } = await seed();
        await seedCertificate(inspectionId, caseId, state);
        await record(caseId, inspectionId);
        expect(await count(caseId)).toBe(1);
      });

      it('記錄之後，這筆點交紀錄不能再產出證明', async () => {
        const { caseId, inspectionId } = await seed();
        await record(caseId, inspectionId);
        await expect(seedCertificate(inspectionId, caseId, 'generated')).rejects.toThrow(/已在系統外完成/);
      });

      it('記錄之後，還沒送簽的證明不能送簽，但能作廢', async () => {
        const { caseId, inspectionId } = await seed();
        const certificateId = await seedCertificate(inspectionId, caseId, 'generated');
        await record(caseId, inspectionId);
        await expect(
          inHost((tx) =>
            tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'x', rule_version = 1 WHERE id = $1`, [certificateId]),
          ),
        ).rejects.toThrow(/已在系統外完成/);
        await inHost((tx) =>
          tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = 'discarded', lapsed_at = now() WHERE id = $1`, [certificateId]),
        );
      });

      it('別的點交紀錄的證明不受影響', async () => {
        const a = await seed();
        const b = await seed();
        await record(a.caseId, a.inspectionId);
        await seedCertificate(b.inspectionId, b.caseId, 'generated');
      });
    });
  });

  describe('只增不改', () => {
    it('UPDATE、DELETE 都被權限擋下', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId);
      await expect(inHost((tx) => tx.query(`UPDATE org.inspection_external_completions SET note = '改' WHERE case_id = $1`, [caseId]))).rejects.toThrow(/permission denied/);
      await expect(inHost((tx) => tx.query(`DELETE FROM org.inspection_external_completions WHERE case_id = $1`, [caseId]))).rejects.toThrow(/permission denied/);
      expect(await count(caseId)).toBe(1);
    });

    it('觸發器也擋（以資料庫擁有者身分改與刪都被擋）', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId);
      const asOwnerInHost = (sql: string) =>
        asRole(db, 'app_owner', async () => {
          await db.query(`SELECT set_config('app.org_id', $1, false)`, [host]);
          await db.query(sql);
        });
      await expect(asOwnerInHost(`UPDATE org.inspection_external_completions SET note = '改'`)).rejects.toThrow(/只增不改/);
      await expect(asOwnerInHost(`DELETE FROM org.inspection_external_completions`)).rejects.toThrow(/只增不改/);
      await expect(asOwnerInHost(`TRUNCATE org.inspection_external_completions`)).rejects.toThrow(/只增不改/);
    });
  });

  describe('成員讀取', () => {
    async function visibleTo(partyId: string, caseId: string): Promise<number> {
      const { rows } = await withTx({ kind: 'party', partyId }, (tx) =>
        tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_external_completions WHERE case_id = $1`, [caseId]),
      );
      return rows[0].n;
    }

    it('出租人、承租人與共同承租人讀得到，其他關係與不是成員的人讀不到', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId);
      for (const relation of CASE_MEMBER_RELATIONS) {
        const allowed = relation === 'lessor' || relation === 'lessee' || relation === 'co_lessee';
        expect({ relation, n: await visibleTo(partyOf[relation], caseId) }).toEqual({ relation, n: allowed ? 1 : 0 });
      }
      expect(await visibleTo(outsider, caseId)).toBe(0);
    });

    it('別的案件的成員讀不到這個案件的紀錄', async () => {
      const a = await seed();
      await record(a.caseId, a.inspectionId);
      const stranger = newUlid();
      await inHost(async (tx) => {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stranger@example.com', 's')`, [stranger]);
        const otherCase = await insertCase(tx, 'sublease', 'move_out');
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), host, otherCase, stranger]);
      });
      expect(await visibleTo(stranger, a.caseId)).toBe(0);
    });

    it('成員只能讀，寫不進來', async () => {
      const { caseId, inspectionId } = await seed();
      await expect(
        withTx({ kind: 'party', partyId: partyOf.lessor }, (tx) =>
          tx.query(
            `INSERT INTO org.inspection_external_completions (id, org_id, case_id, inspection_id, completed_on, note, recorded_by_party_id)
             VALUES ($1, $2, $3, $4, '2026-01-01', '備註', $5)`,
            [newUlid(), host, caseId, inspectionId, partyOf.lessor],
          ),
        ),
      ).rejects.toThrow();
      expect(await count(caseId)).toBe(0);
    });

    it('別的組織讀不到', async () => {
      const { caseId, inspectionId } = await seed();
      await record(caseId, inspectionId);
      const { rows } = await withTx({ kind: 'org', orgId: other }, (tx) => tx.query(`SELECT 1 FROM org.inspection_external_completions`));
      expect(rows).toEqual([]);
    });
  });
});
