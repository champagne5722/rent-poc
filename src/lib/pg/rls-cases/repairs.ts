// 修繕紀錄（MIL-133，migration 0110_inspections_and_repairs）：修繕紀錄、照片、內部備註。三張都是 org 表，沒有 registry 函式，
// 所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import { seedLedgerCase } from './ledger';
import type { CaseScopedRead, OrgTableCase, RegistryFunctionCase, RlsRegistration } from './types';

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

const NO_OBJECT_ID = '參數是呼叫者組織自己的代管租賃案件 ID 與修繕紀錄 ID，不是物件或租賃單位的 ID，沒有「A 組織的物件」可探測。跨組織的逐位元比對、42501 與 22023 在 src/lib/repairs/notify-owner-suite.ts（PGlite 與真實 PostgreSQL 共用，真實 PostgreSQL 版是 notify-owner.pg.test.ts）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.notify_repair_to_owner': {
    probe: null,
    reason: `案件主辦組織（代管業者）專用，呼叫者必須在組織脈絡內（營運者與沒有組織的脈絡 42501，參數空值 22023）。案件不是呼叫者組織的代管租賃案件、紀錄不是這個案件的修繕紀錄、不存在的 ID，一律回 not_found，逐位元相同，不寫通知。同一筆紀錄只通知一次。誰處理修繕由 TypeScript 的 repairHandlerOf 判斷，函式只核對伺服器端事實。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼。對案件出租人所屬的組織寫一則固定內容的站內通知（標題與本文不含姓名、地址與報修內容），收件人是出租人本人，連結是屋主自己的案件頁。收件人與組織由案件的出租人成員推出，呼叫端不能指定。通知 ID 與時間由資料庫產生（#1080）',
    },
  },
  'registry.on_behalf_employments': {
    probe: null,
    reason: `案件主辦組織脈絡內，app.party_id 必須是這個代管租賃案件目前有效的成員（屋主、承租人）。不是成員、案件不是呼叫者組織的代管租賃案件、案件不存在，一律回空陣列，逐位元相同。營運者與沒有組織的脈絡 42501，參數空值 22023。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回判定「有沒有可簽章的專任管理人員」要用的欄位（證書種類、任職狀態與起訖、執業人員狀態與證書效期）。沒有姓名、證號與 email，所以不回傳證號原文與個資。給案件成員用，因為 registry.org_employments 只給業者組織的成員（#1080）',
    },
  },
};

export const repairsRls: RlsRegistration = { orgTables, caseScopedReads, registryFunctions };
