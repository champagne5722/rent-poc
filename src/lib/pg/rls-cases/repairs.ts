// 修繕紀錄（MIL-133，migration 0110_inspections_and_repairs）：修繕紀錄、照片、內部備註。三張都是 org 表，沒有 registry 函式，
// 所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import { seedLedgerCase } from './ledger';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織
const PENETRATION_PARTY = '0000000000000000000000PEN3';

async function seedParty(tx: OrgTx): Promise<string> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name)
     VALUES ($1, 'penetration-repair@example.com', '滲透測試修繕人') ON CONFLICT DO NOTHING`,
    [PENETRATION_PARTY],
  );
  return PENETRATION_PARTY;
}

/** 建案件加一筆修繕紀錄（已報修，主辦組織代為登錄）。 */
export async function seedRepairRecord(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string; partyId: string }> {
  const caseId = await seedLedgerCase(tx, orgId);
  const partyId = await seedParty(tx);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id)
     VALUES ($1, $2, $3, $4, 'host', '滲透測試的報修內容', $4)`,
    [id, orgId, caseId, partyId],
  );
  return { id, caseId, partyId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 修繕紀錄：案件、種類、報修人與報修內容寫入後不改，完成與取消後整列不改，都由觸發器擋下；不可刪
  'org.repair_records': {
    blockedUpdateMessage: /修繕紀錄的案件、種類、報修人與報修內容寫入後不得修改/,
    seed: (tx, orgId) => seedRepairRecord(tx, orgId).then((seeded) => seeded.id),
  },
  // 照片：只增不改，app_rw 沒有 UPDATE 與 DELETE 權限
  'org.repair_photos': {
    appendOnly: true,
    async seed(tx, orgId) {
      const record = await seedRepairRecord(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.repair_photos
           (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
        [id, orgId, record.caseId, record.id, `org/${orgId}/repair/${record.id}/PENETRATION-1.jpg`, 'a'.repeat(64), record.partyId],
      );
      return id;
    },
  },
  // 內部備註：只增不改，app_rw 沒有 UPDATE 與 DELETE 權限
  'org.repair_internal_notes': {
    appendOnly: true,
    async seed(tx, orgId) {
      const record = await seedRepairRecord(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body)
         VALUES ($1, $2, $3, $4, $5, '滲透測試的內部備註')`,
        [id, orgId, record.caseId, record.id, record.partyId],
      );
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.repair_records': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '修繕紀錄與「已轉知屋主」的紀錄（MIL-133）。承租人讀得到自己案件的紀錄。轉租案件的所有權人（owner）讀不到',
  },
  'org.repair_photos': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '修繕照片（MIL-133）。檔案本體另經下載 route 驗成員身分與 SHA-256',
  },
  'org.repair_internal_notes': {
    readableBy: ['lessor'],
    note: '修繕的內部備註（MIL-133）。承租人與共同承租人讀不到，只有出租人讀得到',
  },
};

export const repairsRls: RlsRegistration = { orgTables, caseScopedReads };
