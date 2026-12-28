// 終止通知（#1603，migration 0580_termination_notices）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個，編號不得與其他模組的滲透 party 相同（PEN1 到 PEN7 已被占用）
const PENETRATION_NOTICE_PARTY = '0000000000000000000000PEN8';

/** 建一個生效中的租賃案件，並記一筆終止通知。觸發器要求記錄人等於目前請求的使用者，所以先設 app.party_id。 */
export async function seedTerminationNotice(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string }> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'penetration-notice@example.com', '滲透測試登記人') ON CONFLICT DO NOTHING`,
    [PENETRATION_NOTICE_PARTY],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_NOTICE_PARTY]);
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
     VALUES ($1, $2, 'lease', 'active', 'self_managed', '滲透測試終止通知案件', '2026-01-01', '2027-12-31')`,
    [caseId, orgId],
  );
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.termination_notices
       (id, org_id, case_id, given_by, basis, cause, noticed_on, served_on, method, termination_date, reason,
        evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
     VALUES ($1, $2, $3, 'lessee', 'lessee_statutory', 'uninhabitable', '2026-01-01', '2026-01-02', 'mail', '2026-03-31', '滲透測試原因',
             'org/' || $2 || '/termination-notice/penetration.pdf', repeat('a', 64), '回執.pdf', 'application/pdf', $4)`,
    [id, orgId, caseId, PENETRATION_NOTICE_PARTY],
  );
  return { id, caseId };
}

const orgTables: Record<string, OrgTableCase> = {
  // 只增不改：觸發器擋 UPDATE、DELETE 與 TRUNCATE，app_rw 沒有這三種權限
  'org.termination_notices': { appendOnly: true, seed: (tx, orgId) => seedTerminationNotice(tx, orgId).then((seeded) => seeded.id) },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.termination_notices': {
    readableBy: [],
    note: '終止通知（#1603）。含證明檔的位置與記錄人，所以不開 member_read。出租人與承租人經 API 讀有效那一筆的種類、日期與原因，由 withCaseMemberTx 切到案件所在的組織',
  },
};

export const terminationNoticeRls: RlsRegistration = { orgTables, caseScopedReads };
