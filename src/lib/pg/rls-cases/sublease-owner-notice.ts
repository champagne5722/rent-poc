import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
// 轉租簽約後通知屋主的留存（MIL-211 資料段二甲，migration 0040_contracts_and_cases）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織。
// 編號不得與其他模組的滲透 party 相同（PEN1 到 PEN3 已被占用）：真實 PostgreSQL 的測試共用同一個資料庫
const PENETRATION_OWNER = '0000000000000000000000PEN4';
const PENETRATION_OWNER_EMAIL = 'penetration-notice-owner@example.com';

export interface SeededSubleaseOwnerNotice {
  id: string;
  caseId: string;
  contractId: string;
  emailId: string;
  ownerPartyId: string;
}

/**
 * 建一個已簽完的轉租案件（屋主是 owner 成員），排入一封通知屋主的信，並留存一列。
 * 觸發器要求案件是轉租案件、合約是案件目前已簽完的轉租合約、收件人是 owner 成員的帳號 email、留存的內容與信一致。
 */
export async function seedSubleaseOwnerNotice(tx: OrgTx, orgId: string): Promise<SeededSubleaseOwnerNotice> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '滲透測試屋主') ON CONFLICT DO NOTHING`,
    [PENETRATION_OWNER, PENETRATION_OWNER_EMAIL],
  );
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title)
     VALUES ($1, $2, 'active', NULL, 'sublease', '滲透測試轉租案件')`,
    [caseId, orgId],
  );
  const contractId = newUlid();
  await tx.query(
    `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id)
     VALUES ($1, $2, 'sublease', 'completed', '{}'::jsonb, '[]'::jsonb, $3)`,
    [contractId, orgId, caseId],
  );
  await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
  await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [
    newUlid(),
    orgId,
    caseId,
    PENETRATION_OWNER,
  ]);
  const emailId = newUlid();
  await tx.query(
    `INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text)
     VALUES ($1, $2, 'sublease.owner_notice', $3, '滲透測試包租業者', '轉租通知', '滲透測試內文')`,
    [emailId, orgId, PENETRATION_OWNER_EMAIL],
  );
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.sublease_owner_notices
       (id, org_id, case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin)
     VALUES ($1, $2, $3, $4, $5, $6, '轉租通知', '滲透測試內文', $7, 'contract_completed')`,
    [id, orgId, caseId, contractId, PENETRATION_OWNER, PENETRATION_OWNER_EMAIL, emailId],
  );
  return { id, caseId, contractId, emailId, ownerPartyId: PENETRATION_OWNER };
}

const orgTables: Record<string, OrgTableCase> = {
  // 通知屋主的留存：只增不改。觸發器擋 UPDATE、DELETE 與 TRUNCATE，app_rw 沒有這三種權限
  'org.sublease_owner_notices': {
    appendOnly: true,
    seed: (tx, orgId) => seedSubleaseOwnerNotice(tx, orgId).then((seeded) => seeded.id),
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.sublease_owner_notices': {
    readableBy: [],
    note: '轉租簽約後通知屋主的留存（MIL-211）。內文含次承租人的姓名與通訊地址，只有主辦組織讀得到。屋主（owner）、承租人與出租人的成員讀取一律不開，屋主只經 email 收到那一封法定的通知',
  },
};

export const subleaseOwnerNoticeRls: RlsRegistration = { orgTables, caseScopedReads };
