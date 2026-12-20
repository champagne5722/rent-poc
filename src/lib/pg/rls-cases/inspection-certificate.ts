// 點交證明（MIL-138 段二，migration 0110_inspections_and_repairs）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import { seedInspectionRecord } from './inspection';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

/** 建案件、已確認的點交紀錄，再寫一列點交證明（generated）。回傳證明 ID。 */
export async function seedInspectionCertificate(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string; recordId: string; partyId: string }> {
  // 紀錄要先走到已確認：觸發器要求案件有承租人，而且每位承租人都有確認列
  const record = await seedInspectionRecord(tx, orgId, { pending: true });
  await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [
    newUlid(),
    orgId,
    record.caseId,
    record.partyId,
  ]);
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [record.partyId]); // 寫入者必須是承租人本人（0341）
  await tx.query(
    `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`,
    [newUlid(), orgId, record.caseId, record.id, record.partyId],
  );
  await tx.query(`SELECT set_config('app.party_id', '', true)`);
  await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [record.id]);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
     VALUES ($1, $2, $3, $4, 'move_in', '{"version":1}'::jsonb, $5, $6)`,
    [id, orgId, record.caseId, record.id, 'e'.repeat(64), record.partyId],
  );
  return { id, caseId: record.caseId, recordId: record.id, partyId: record.partyId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 點交證明：案件、紀錄、種類與內容快照寫入後不改，由觸發器擋下（比 RLS 的 WITH CHECK 先執行）；不可刪，app_rw 沒有 DELETE 權限
  'org.inspection_certificates': {
    blockedUpdateMessage: /點交證明的案件、紀錄、種類與內容快照寫入後不得修改/,
    seed: (tx, orgId) => seedInspectionCertificate(tx, orgId).then((seeded) => seeded.id),
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.inspection_certificates': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '點交證明（MIL-138 段二）。承租人與共同承租人只讀得到已送簽的證明（sent_at 有值），讀不到還沒送簽或送簽前作廢的。轉租案件的所有權人（owner）讀不到',
  },
};

export const inspectionCertificateRls: RlsRegistration = { orgTables, caseScopedReads };
