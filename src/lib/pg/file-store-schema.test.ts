import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';

// MIL-87：已簽檔案的紀錄只存物件 key 與 SHA-256，不存本機路徑。用管理者身分寫入（繞過 RLS），只驗約束。

describe('org.sign_task_files 與 outbox 的約束', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  const orgId = newUlid();
  const taskId = newUlid();

  beforeAll(async () => {
    testDb = await createTestDb();
    db = await testDb.raw();
    await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner')`, [orgId]);
    await db.query(
      `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
       VALUES ($1, $2, 'mock', 'task', 'contract', $3)`,
      [taskId, orgId, newUlid()],
    );
  });

  afterAll(() => testDb.close());

  it('沒有本機路徑欄位', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'org' AND table_name = 'sign_task_files'",
    );
    const names = rows.map((r) => r.column_name);
    expect(names).not.toContain('rel_path');
    expect(names).toEqual(expect.arrayContaining(['object_key', 'sha256']));
  });

  it('FORCE RLS 有效', async () => {
    const { rows } = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'org.sign_task_files'::regclass",
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it('outbox 接受 save_sign_task_files，擋下未知的 action', async () => {
    await db.query(
      `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id) VALUES ($1, $2, 'save_sign_task_files', 'contract', $3)`,
      [newUlid(), orgId, newUlid()],
    );
    await expect(
      db.query(`INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id) VALUES ($1, $2, 'bogus', 'contract', $3)`, [
        newUlid(),
        orgId,
        newUlid(),
      ]),
    ).rejects.toThrow(/outbox_action_check/);
  });

  it('SHA-256 格式受約束', async () => {
    await expect(
      db.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size)
         VALUES ($1, $2, $3, 'signed_pdf', 'saved', 'x.pdf', $4, 'not-a-hash', 1)
         ON CONFLICT (org_id, sign_task_id, kind) DO UPDATE SET sha256 = excluded.sha256`,
        [newUlid(), orgId, taskId, `org/${orgId}/sign-tasks/${taskId}/x.pdf`],
      ),
    ).rejects.toThrow(/sign_task_files_sha256_format/);
  });
});
