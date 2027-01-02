// 起租前解除（#1561，migration 0600）。org 表，沒有 registry 函式，所以沒有個資揭露登記。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個，編號不得與其他模組的滲透 party 相同（PEN1 到 PEN8 已被占用，PEN8 在 #1603）
const PENETRATION_PARTY = '0000000000000000000000PEN9';

/** 建一件還沒起租的租賃案件，送出一份起租前解除。觸發器要求送出的人等於目前請求的使用者，所以先設 app.party_id。 */
async function seedCancellation(tx: OrgTx, orgId: string): Promise<{ id: string; caseId: string }> {
  await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'penetration-cancellation@example.com', '滲透測試承租人') ON CONFLICT DO NOTHING`, [PENETRATION_PARTY]);
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_PARTY]);
  const [caseId, id] = [newUlid(), newUlid()];
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
     VALUES ($1, $2, 'lease', 'active', 'self_managed', '滲透測試起租前解除案件', org.inspection_today() + 30, org.inspection_today() + 394)`,
    [caseId, orgId],
  );
  await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange(now(), NULL))`, [newUlid(), orgId, caseId, PENETRATION_PARTY]);
  await tx.query(
    `INSERT INTO org.before_start_cancellations (id, org_id, case_id, reason, sent_on, term_start, proposed_by_party_id)
     VALUES ($1, $2, $3, '滲透測試原因', org.inspection_today(), org.inspection_today() + 30, $4)`,
    [id, orgId, caseId, PENETRATION_PARTY],
  );
  return { id, caseId };
}

async function seedConsent(tx: OrgTx, orgId: string): Promise<string> {
  const { id: cancellationId, caseId } = await seedCancellation(tx, orgId);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.before_start_cancellation_consents
       (id, org_id, case_id, cancellation_id, party_id, method, signed_on, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
     VALUES ($1, $2, $3, $4, $5, 'paper', org.inspection_today(), 'org/' || $2 || '/before-start-cancellation/penetration.pdf', repeat('a', 64), '同意書.pdf', 'application/pdf', $5)`,
    [id, orgId, caseId, cancellationId, PENETRATION_PARTY],
  );
  return id;
}

async function seedNotice(tx: OrgTx, orgId: string): Promise<string> {
  const { id: cancellationId, caseId } = await seedCancellation(tx, orgId);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.before_start_cancellation_notices (id, org_id, case_id, cancellation_id, party_id, event, not_queued_reason) VALUES ($1, $2, $3, $4, $5, 'proposed', 'no_email')`,
    [id, orgId, caseId, cancellationId, PENETRATION_PARTY],
  );
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.before_start_cancellations': { blockedUpdateMessage: /內容送出後不得修改/, seed: (tx, orgId) => seedCancellation(tx, orgId).then((seeded) => seeded.id) },
  // 只增不改：觸發器擋 UPDATE、DELETE 與 TRUNCATE，app_rw 沒有這三種權限
  'org.before_start_cancellation_consents': { appendOnly: true, seed: seedConsent },
  'org.before_start_cancellation_notices': { appendOnly: true, seed: seedNotice },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.before_start_cancellations': { readableBy: [], note: '起租前解除（#1561）。含屋主填的原因，承租人不登入，所以不開 member_read。只有主辦組織讀得到' },
  'org.before_start_cancellation_consents': { readableBy: [], note: '起租前解除的同意（#1561）。含雙方簽名掃描檔的位置，不開 member_read。只有主辦組織讀得到' },
  'org.before_start_cancellation_notices': { readableBy: [], note: '起租前解除通知承租人的紀錄（#1561）。含其他承租人有沒有收到信，不開 member_read。只有主辦組織讀得到' },
};

export const beforeStartCancellationRls: RlsRegistration = { orgTables, caseScopedReads };
