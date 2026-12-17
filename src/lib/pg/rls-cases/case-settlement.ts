// 系統外結算紀錄（MIL-243 資料段，migration 0040_contracts_and_cases）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織。
// 編號不得與其他模組的滲透 party 相同（PEN1 到 PEN4 已被占用）：真實 PostgreSQL 的測試共用同一個資料庫
export const PENETRATION_SETTLEMENT_PARTY = '0000000000000000000000PEN5';

/**
 * 建一個結算中的租賃案件，並在這個交易記一筆系統外結算紀錄。
 * 觸發器要求案件是租賃案件、正在結算中、記錄人等於目前請求的使用者（app.party_id），所以先設 app.party_id。
 */
export async function seedCaseSettlement(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string }> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'penetration-settlement@example.com', '滲透測試結算人') ON CONFLICT DO NOTHING`,
    [PENETRATION_SETTLEMENT_PARTY],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_SETTLEMENT_PARTY]);
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
     VALUES ($1, $2, 'lease', 'settling', 'self_managed', '滲透測試結算中案件')`,
    [caseId, orgId],
  );
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.case_settlements (id, org_id, case_id, method, settled_on, note, recorded_by_party_id)
     VALUES ($1, $2, $3, 'external', '2026-01-01', '滲透測試備註', $4)`,
    [id, orgId, caseId, PENETRATION_SETTLEMENT_PARTY],
  );
  return { id, caseId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 系統外結算紀錄：只增不改。觸發器擋 UPDATE、DELETE 與 TRUNCATE，app_rw 沒有這三種權限
  'org.case_settlements': {
    appendOnly: true,
    seed: (tx, orgId) => seedCaseSettlement(tx, orgId).then((seeded) => seeded.id),
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.case_settlements': {
    readableBy: [],
    note: '系統外結算紀錄（MIL-243）。備註與證明檔是業者與屋主、承租人之間的結算說明，只有主辦組織讀得到。屋主、承租人與其他成員的讀取一律不開，他們只看到案件已結案',
  },
};

export const caseSettlementRls: RlsRegistration = { orgTables, caseScopedReads };
