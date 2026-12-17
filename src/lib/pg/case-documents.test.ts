import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '../case-store/link-sql';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 案件的標的、前提關係、文件項目與非合約的簽署文件存得下，而且守得住（#855，ADR-0112）。以 app_rw 寫入，RLS 生效。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let orgA: string;
let orgB: string;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'practice'), ($2, '乙', 'practice')`, [orgA, orgB]));
});

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
const inB = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgB }, fn);

async function unit(tx: OrgTx, anchorId = newUlid()): Promise<string> {
  const id = newUlid();
  await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, id, '測試地址']);
  return id;
}

async function newCase(tx: OrgTx, caseKind: string, extra: { state?: string; unitId?: string; businessType?: string } = {}): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, '案件', $5)`,
    [id, caseKind, extra.state ?? 'draft', caseKind === 'lease' ? (extra.businessType ?? 'managed') : null, extra.unitId ?? null],
  );
  return id;
}

async function contract(tx: OrgTx, caseId: string, type = 'master_lease'): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, current_setting('app.org_id', true), $2, '{}'::jsonb, '[]'::jsonb, $3)`, [id, type, caseId]);
  return id;
}

async function document(tx: OrgTx, caseId: string, type = 'sublease_consent'): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, current_setting('app.org_id', true), $2, $3)`, [id, caseId, type]);
  return id;
}

describe('五種業務都存得下', () => {
  it.each(['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'])('%s：案件、標的與契約項目', async (kind) => {
    await inA(async (tx) => {
      const unitId = await unit(tx);
      const caseId = await newCase(tx, kind, { unitId });
      const contractId = await contract(tx, caseId, kind);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      expect((await tx.query('SELECT asset_type, rental_unit_id FROM org.case_targets WHERE case_id = $1', [caseId])).rows).toEqual([{ asset_type: 'property', rental_unit_id: unitId }]);
      expect((await tx.query('SELECT requirement_key, subject_id FROM org.case_documents WHERE case_id = $1', [caseId])).rows).toEqual([{ requirement_key: `${kind}.contract`, subject_id: contractId }]);
    });
  });

  it('委託租賃案件用委託案件的六個狀態', async () => {
    await expect(inA((tx) => newCase(tx, 'letting_mandate', { state: 'expired' }))).resolves.toBeTruthy();
    await expect(inA((tx) => newCase(tx, 'letting_mandate', { state: 'move_out' }))).rejects.toThrow(/cases_state_by_case_kind/);
  });
});

describe('標的', () => {
  it('物件的編號由租賃單位帶入，寫入的值不算數', async () => {
    await inA(async (tx) => {
      const anchorId = newUlid();
      const unitId = await unit(tx, anchorId);
      const caseId = await newCase(tx, 'lease', { unitId });
      expect((await tx.query('SELECT asset_id FROM org.case_targets WHERE case_id = $1', [caseId])).rows).toEqual([{ asset_id: anchorId }]);
    });
  });

  const addTarget = (tx: OrgTx, caseId: string, unitId: string) =>
    tx.query(`INSERT INTO org.case_targets (org_id, case_id, rental_unit_id, asset_id) VALUES (current_setting('app.org_id', true), $1, $2, 'x')`, [caseId, unitId]);

  it('租賃案件只有一個標的。包租案件的標的必須在同一個物件', async () => {
    const seeded = await inA(async (tx) => {
      const [a, b] = [await unit(tx), await unit(tx)];
      return { a, b, lease: await newCase(tx, 'lease', { unitId: a }), master: await newCase(tx, 'master_lease', { unitId: a }) };
    });
    await expect(inA((tx) => addTarget(tx, seeded.lease, seeded.b))).rejects.toThrow(/只能有一個標的/);
    await expect(inA((tx) => addTarget(tx, seeded.master, seeded.b))).rejects.toThrow(/同一個物件/);
  });

  it('案件離開草稿之後，標的不得刪除', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx), state: 'active' }));
    await expect(inA((tx) => tx.query('DELETE FROM org.case_targets WHERE case_id = $1', [caseId]))).rejects.toThrow(/標的不得增減/);
  });
});

describe('文件項目', () => {
  it('同一個項目只有一列，契約以外的項目不影響案件目前的合約', async () => {
    await inA(async (tx) => {
      const caseId = await newCase(tx, 'master_lease');
      const [contractId, consentId] = [await contract(tx, caseId), await document(tx, caseId)];
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await tx.query(
        `INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id) VALUES ($1, $2, 'master_lease.sublease_consent', 'sublease_consent', $3)`,
        [orgA, caseId, consentId],
      );
      expect((await tx.query('SELECT org.case_contract_id($1, $2) AS id', [orgA, caseId])).rows).toEqual([{ id: contractId }]);
    });
  });

  it('項目不能指向別的組織的合約', async () => {
    const foreign = await inB(async (tx) => contract(tx, await newCase(tx, 'master_lease')));
    const caseId = await inA((tx) => newCase(tx, 'master_lease'));
    await expect(inA((tx) => tx.query(ATTACH_CONTRACT_SQL, [caseId, foreign]))).rejects.toThrow(/foreign key/);
  });

  it('草稿合約刪除時，項目回到沒有標的', async () => {
    await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease');
      const contractId = await contract(tx, caseId, 'lease');
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await tx.query('DELETE FROM org.contracts WHERE id = $1', [contractId]);
      expect((await tx.query('SELECT 1 FROM org.case_documents WHERE case_id = $1', [caseId])).rows).toEqual([]);
    });
  });
});

describe('非合約的簽署文件：送簽之後不得改寫', () => {
  const setStatus = (id: string, status: string) =>
    inA((tx) => tx.query(`UPDATE org.documents SET status = $2, completed_at = CASE WHEN $2 = 'completed' THEN now() END WHERE id = $1`, [id, status]));
  const setContent = (id: string) => inA((tx) => tx.query(`UPDATE org.documents SET field_values = '{"a":1}'::jsonb WHERE id = $1`, [id]));

  it('草稿能改內容，送簽後與完成後都不能，也不能改回草稿', async () => {
    const id = await inA(async (tx) => document(tx, await newCase(tx, 'master_lease')));
    await setContent(id);
    await setStatus(id, 'signing');
    await expect(inA((tx) => tx.query(`UPDATE org.documents SET field_values = '{}'::jsonb WHERE id = $1`, [id]))).rejects.toThrow(/不得改寫/);
    await setStatus(id, 'completed');
    await expect(setStatus(id, 'draft')).rejects.toThrow(/不能從/);
    await expect(inA((tx) => tx.query('DELETE FROM org.documents WHERE id = $1', [id]))).rejects.toThrow(/不得刪除/);
  });
});

describe('前提關係', () => {
  it('轉租連包租、代管租賃連委託管理，同一種關係只有一個', async () => {
    await inA(async (tx) => {
      const [master, next, sub] = [await newCase(tx, 'master_lease'), await newCase(tx, 'master_lease'), await newCase(tx, 'sublease')];
      await tx.query(LINK_CASE_SQL, [sub, 'sublet_under', master]);
      await tx.query(LINK_CASE_SQL, [sub, 'sublet_under', next]);
      expect((await tx.query('SELECT kind, prerequisite_case_id FROM org.case_links WHERE case_id = $1', [sub])).rows).toEqual([{ kind: 'sublet_under', prerequisite_case_id: next }]);
      const [mandate, lease] = [await newCase(tx, 'management'), await newCase(tx, 'lease')];
      await expect(tx.query(LINK_CASE_SQL, [lease, 'managed_under', mandate])).resolves.toBeTruthy();
    });
  });

  it('案件種類對不上的關係擋下', async () => {
    const ids = await inA(async (tx) => ({ master: await newCase(tx, 'master_lease'), lease: await newCase(tx, 'lease'), self: await newCase(tx, 'lease', { businessType: 'self_managed' }), mandate: await newCase(tx, 'management') }));
    await expect(inA((tx) => tx.query(LINK_CASE_SQL, [ids.lease, 'sublet_under', ids.master]))).rejects.toThrow(/沒有這種前提關係/);
    await expect(inA((tx) => tx.query(LINK_CASE_SQL, [ids.self, 'managed_under', ids.mandate]))).rejects.toThrow(/沒有這種前提關係/);
    await expect(inA((tx) => tx.query(LINK_CASE_SQL, [ids.lease, 'managed_under', ids.master]))).rejects.toThrow(/前提案件不存在/);
  });

  it('別的組織的案件和不存在的案件，錯誤相同', async () => {
    const foreign = await inB((tx) => newCase(tx, 'master_lease'));
    const sub = await inA((tx) => newCase(tx, 'sublease'));
    const outcome = (id: string) => inA((tx) => tx.query(LINK_CASE_SQL, [sub, 'sublet_under', id])).then(() => null, (e: { code?: string; message?: string }) => [e.code, e.message]);
    expect(await outcome(foreign)).toEqual(await outcome(newUlid()));
  });

  it('應用程式不能自己寫仲介成交的前提', async () => {
    const ids = await inA(async (tx) => ({ lease: await newCase(tx, 'lease'), letting: await newCase(tx, 'letting_mandate') }));
    await expect(inA((tx) => tx.query(LINK_CASE_SQL, [ids.lease, 'brokered_under', ids.letting]))).rejects.toThrow(/只由平台帶入/);
  });
});
