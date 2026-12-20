// 點交證明在系統外完成的紀錄（MIL-254 資料段，migration 0110_inspections_and_repairs）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織。
// 編號不得與其他模組的滲透 party 相同（PEN1 到 PEN5 已被占用）：真實 PostgreSQL 的測試共用同一個資料庫
export const PENETRATION_EXTERNAL_COMPLETION_PARTY = '0000000000000000000000PEN6';

/**
 * 建一個退租中的租賃代管案件、已確認的退租點交，並在這個交易記一筆系統外完成的紀錄。
 * 觸發器要求案件是租賃代管、包租或轉租案件而且在退租中、點交紀錄是已確認的退租點交、記錄人等於目前請求的使用者（app.party_id）。
 */
export async function seedInspectionExternalCompletion(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string; inspectionId: string }> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name)
     VALUES ($1, 'penetration-external-completion@example.com', '滲透測試系統外完成記錄人') ON CONFLICT DO NOTHING`,
    [PENETRATION_EXTERNAL_COMPLETION_PARTY],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_EXTERNAL_COMPLETION_PARTY]);
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
     VALUES ($1, $2, 'lease', 'move_out', 'managed', '滲透測試退租中案件')`,
    [caseId, orgId],
  );
  await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [
    newUlid(),
    orgId,
    caseId,
    PENETRATION_EXTERNAL_COMPLETION_PARTY,
  ]);
  const inspectionId = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id)
     VALUES ($1, $2, $3, 'move_out', '[]'::jsonb, $4)`,
    [inspectionId, orgId, caseId, PENETRATION_EXTERNAL_COMPLETION_PARTY],
  );
  await tx.query(
    `UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`,
    [inspectionId, PENETRATION_EXTERNAL_COMPLETION_PARTY],
  );
  const priorActor = (await tx.query<{ p: string | null }>(`SELECT current_setting('app.party_id', true) AS p`)).rows[0].p ?? '';
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_EXTERNAL_COMPLETION_PARTY]); // 寫入者必須是承租人本人（0341）
  await tx.query(
    `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`,
    [newUlid(), orgId, caseId, inspectionId, PENETRATION_EXTERNAL_COMPLETION_PARTY],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [priorActor]);
  await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [inspectionId]);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_external_completions (id, org_id, case_id, inspection_id, completed_on, note, recorded_by_party_id)
     VALUES ($1, $2, $3, $4, '2026-01-01', '滲透測試備註', $5)`,
    [id, orgId, caseId, inspectionId, PENETRATION_EXTERNAL_COMPLETION_PARTY],
  );
  return { id, caseId, inspectionId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 點交證明在系統外完成的紀錄：只增不改。觸發器擋 UPDATE、DELETE 與 TRUNCATE，app_rw 沒有這三種權限
  'org.inspection_external_completions': {
    appendOnly: true,
    seed: (tx, orgId) => seedInspectionExternalCompletion(tx, orgId).then((seeded) => seeded.id),
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.inspection_external_completions': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '點交證明在系統外完成的紀錄（MIL-254）。出租人、承租人與共同承租人讀得到列，讓點交頁顯示「證明在系統外完成」與完成日期；備註與掃描檔只由主辦組織的 route 回傳，案件成員的 route 用白名單只回日期與記錄時間。轉租案件的所有權人（owner）讀不到',
  },
};

export const inspectionExternalCompletionRls: RlsRegistration = { orgTables, caseScopedReads };
