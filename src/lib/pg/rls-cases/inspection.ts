// 入住與退租點交（MIL-135，migration 0110_inspections_and_repairs）：點交紀錄、照片、補充紀錄、承租人確認。四張表都是 org 表，沒有 registry 函式，
// 所以沒有個資揭露登記。退租的催告表（MIL-136，migration 0110_inspections_and_repairs）同樣是 org 表，沒有 registry 函式。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import { seedLedgerCase } from './ledger';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織
const PENETRATION_PARTY = '0000000000000000000000PEN2';

async function seedParty(tx: OrgTx): Promise<string> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name)
     VALUES ($1, 'penetration-inspection@example.com', '滲透測試點交人') ON CONFLICT DO NOTHING`,
    [PENETRATION_PARTY],
  );
  return PENETRATION_PARTY;
}

/** 建案件加一筆點交紀錄。pending 為真時送出（草稿到待承租人確認），補充紀錄與承租人確認的種子要用。 */
export async function seedInspectionRecord(
  tx: OrgTx,
  orgId: string,
  options: { pending?: boolean; kind?: 'move_in' | 'move_out' } = {},
): Promise<{ id: string; caseId: string; partyId: string }> {
  const caseId = await seedLedgerCase(tx, orgId);
  const partyId = await seedParty(tx);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id)
     VALUES ($1, $2, $3, $5, '[]'::jsonb, $4)`,
    [id, orgId, caseId, partyId, options.kind ?? 'move_in'],
  );
  if (options.pending) {
    await tx.query(
      `UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`,
      [id, partyId],
    );
  }
  return { id, caseId, partyId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 催告（MIL-136，migration 0110_inspections_and_repairs）：只增不改。種子先建送出的退租點交，所定期限用資料庫的今天加 5 天
  'org.inspection_demand_notices': {
    appendOnly: true,
    async seed(tx, orgId) {
      const record = await seedInspectionRecord(tx, orgId, { pending: true, kind: 'move_out' });
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
         VALUES ($1, $2, $3, $4, org.inspection_today(), org.inspection_today() + 5, 'email', '滲透測試催告', $5)`,
        [id, orgId, record.caseId, record.id, record.partyId],
      );
      await tx.query(`SELECT set_config('app.party_id', '', true)`);
      return id;
    },
  },
  // 點交紀錄：案件、種類與建立者寫入後不改，送出後內容也不改，都由觸發器擋下；不可刪
  'org.inspection_records': {
    blockedUpdateMessage: /點交紀錄的案件、種類與建立者寫入後不得修改/,
    seed: (tx, orgId) => seedInspectionRecord(tx, orgId).then((seeded) => seeded.id),
  },
  // 照片：整列不得修改，只有草稿能刪
  'org.inspection_photos': {
    blockedUpdateMessage: /照片寫入後不得修改/,
    async seed(tx, orgId) {
      const record = await seedInspectionRecord(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_photos
           (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
        [id, orgId, record.caseId, record.id, `org/${orgId}/inspection/${record.id}/PENETRATION-1.jpg`, 'a'.repeat(64), record.partyId],
      );
      return id;
    },
  },
  // 補充紀錄：只增不改，app_rw 沒有 UPDATE 與 DELETE 權限
  'org.inspection_supplements': {
    appendOnly: true,
    async seed(tx, orgId) {
      const record = await seedInspectionRecord(tx, orgId, { pending: true });
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, body)
         VALUES ($1, $2, $3, $4, $5, 'lessor_side', '滲透測試補充')`,
        [id, orgId, record.caseId, record.id, record.partyId],
      );
      await tx.query(`SELECT set_config('app.party_id', '', true)`);
      return id;
    },
  },
  // 承租人確認：只增不改。寫入者必須是案件目前有效的承租人，所以種子先加承租人成員
  'org.inspection_confirmations': {
    appendOnly: true,
    async seed(tx, orgId) {
      const record = await seedInspectionRecord(tx, orgId, { pending: true });
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`,
        [newUlid(), orgId, record.caseId, record.partyId],
      );
      const id = newUlid();
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [record.partyId]); // 寫入者必須是承租人本人（0341）
      await tx.query(
        `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation)
         VALUES ($1, $2, $3, $4, $5, 'lessee')`,
        [id, orgId, record.caseId, record.id, record.partyId],
      );
      await tx.query(`SELECT set_config('app.party_id', '', true)`);
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.inspection_demand_notices': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '退租點交的催告（MIL-136）。承租人與共同承租人有權知道自己被催告。只在退租點交送出之後才有列。轉租案件的所有權人（owner）讀不到',
  },
  'org.inspection_records': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '點交紀錄（MIL-135）。承租人與共同承租人讀不到草稿，送出後才讀得到。轉租案件的所有權人（owner）讀不到',
  },
  'org.inspection_photos': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '點交照片（MIL-135）。承租人讀不到草稿的照片。檔案本體另經下載 route 驗成員身分與 SHA-256',
  },
  'org.inspection_supplements': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '補充紀錄（MIL-135）。只在送出之後才有列。承租人的不同意意見在這裡',
  },
  'org.inspection_confirmations': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '承租人確認（MIL-135）。每位承租人一列。共同承租人看得到彼此是否已確認',
  },
};

export const inspectionRls: RlsRegistration = { orgTables, caseScopedReads };
