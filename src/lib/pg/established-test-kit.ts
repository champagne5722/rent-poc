import type { PGliteInterface } from '@electric-sql/pglite';
import type { Client } from 'pg';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { asRole } from './test-harness';
import { newUlid } from './ulid';
import type { WithTx } from './with-tx';

const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;


// 測試用（MIL-222）：不經核對流程，直接讓一個物件成立，並讓一個組織有已核對的所有權節點。
// 給直接用 SQL 蓋資料的 schema 測試用：它們測的是別的函式，只是需要「物件已成立」這個前提。
// 走 route 的測試一律用 ownership/test-kit.ts 的 verifyProperty，不要用這裡。
// 做法：以 app_owner 暫停成立時間的守門觸發器，填成立時間。節點由待驗證轉已核對，轉移本身是合法的，不用暫停守門。

/**
 * 讓錨點成立（成立時間填現在，錨點必須已有建號），並替組織建一個已核對的節點。
 * 錨點已成立時只補節點。組織已有未失效的節點時，不再建。
 */
export async function establishDirect(db: PGliteInterface, orgId: string, anchorId: string, ownerName: string = TEST_OWNER_NAME): Promise<void> {
  await asRole(db, 'app_owner', async () => {
    await db.query('ALTER TABLE registry.anchors DISABLE TRIGGER anchors_established_guard');
    try {
      await db.query('UPDATE registry.anchors SET established_at = coalesce(established_at, now()) WHERE id = $1', [anchorId]);
    } finally {
      await db.query('ALTER TABLE registry.anchors ENABLE TRIGGER anchors_established_guard');
    }
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      const { rows } = await db.query('SELECT 1 FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status <> $3', [anchorId, orgId, 'lapsed']);
      if (rows.length > 0) return;
      const nodeId = newUlid();
      await db.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [nodeId, orgId, anchorId]);
      const submission = submissionRow(orgId, nodeId, ownerName);
      await db.query(SUBMISSION_SQL, submission);
      await db.query(
        `UPDATE org.ownership_nodes
            SET status = 'verified', key_match = true, holder_match = true, holder_masked = '王○明', checked_at = now(), status_changed_at = now(),
                current_submission_id = $2
          WHERE id = $1`,
        [nodeId, submission[0]],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

/**
 * 已核對節點的送件裡，屋主主張的姓名（#1286）。契約上屋主那一方印這個姓名，所以是完整的假姓名，不是遮罩姓名。
 * 謄本的遮罩姓名（holder_masked）照舊是「王○明」。
 */
export const TEST_OWNER_NAME = '王大明';

// 已核對節點的目前送件。送件只增不改，原檔不存在（key 只要有組織前綴）
const SUBMISSION_SQL = `INSERT INTO org.ownership_submissions
  (id, org_id, node_id, seq, claimed_owner_name, acquired_at, city_code, town_code, section_code, building_no, sub_no,
   object_key, sha256, byte_size, content_type, file_name, uploaded_by)
  VALUES ($1, $2, $3, 1, $4, now(), 'A', '02', '0021', '00001', '000', $5, repeat('a', 64), 1, 'application/pdf', '測試謄本.pdf', $6)`;

function submissionRow(orgId: string, nodeId: string, ownerName: string): [string, string, string, string, string, string] {
  const id = newUlid();
  return [id, orgId, nodeId, ownerName, `org/${orgId}/transcripts/${id}.pdf`, newUlid()];
}

let buildingSeq = 0;

/** 先以呼叫者組織的身分補建號（真實路徑，建號每次不同），再讓錨點成立並替組織建已核對的節點。 */
export async function keyAndEstablish(db: PGliteInterface, withTx: WithTx, orgId: string, anchorId: string): Promise<void> {
  buildingSeq += 1;
  await withTx({ kind: 'org', orgId }, (tx) =>
    tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, plain.cityCode, plain.townCode, plain.code, String(1000 + buildingSeq), newUlid()]),
  );
  await establishDirect(db, orgId, anchorId);
}

/**
 * 真實 PostgreSQL 版（*.pg.test.ts 用）：owner 是管理者連線。補建號走真實路徑，成立時間與節點狀態由管理者連線寫。
 * 管理者連線換成 app_owner 才寫，與 PGlite 版相同。
 */
export async function keyAndEstablishPg(owner: Client, withTx: WithTx, orgId: string, anchorId: string): Promise<void> {
  buildingSeq += 1;
  await withTx({ kind: 'org', orgId }, (tx) =>
    tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, plain.cityCode, plain.townCode, plain.code, String(3000 + buildingSeq), newUlid()]),
  );
  const nodeId = newUlid();
  const submission = submissionRow(orgId, nodeId, TEST_OWNER_NAME);
  await withTx({ kind: 'org', orgId }, async (tx) => {
    await tx.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [nodeId, orgId, anchorId]);
    await tx.query(SUBMISSION_SQL, submission);
  });
  // 以 app_owner 的身分寫：它擁有表，能暫停觸發器。FORCE RLS 對它也生效，所以先設組織脈絡
  await owner.query('SET ROLE app_owner');
  try {
    await owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    await owner.query('ALTER TABLE registry.anchors DISABLE TRIGGER anchors_established_guard');
    try {
      await owner.query('UPDATE registry.anchors SET established_at = coalesce(established_at, now()) WHERE id = $1', [anchorId]);
    } finally {
      await owner.query('ALTER TABLE registry.anchors ENABLE TRIGGER anchors_established_guard');
    }
    await owner.query(
      `UPDATE org.ownership_nodes
          SET status = 'verified', key_match = true, holder_match = true, holder_masked = '王○明', checked_at = now(), status_changed_at = now(),
              current_submission_id = $2
        WHERE id = $1`,
      [nodeId, submission[0]],
    );
  } finally {
    await owner.query(`SELECT set_config('app.org_id', '', false)`);
    await owner.query('RESET ROLE');
  }
}
