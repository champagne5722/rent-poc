// 把附件二交給轉租案件承租人與共同承租人的紀錄與連結（#1053，migration 0420）。
import { createHash } from 'node:crypto';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, ControlTableException, OrgTableCase, RlsRegistration } from './types';

// 編號不得與其他模組的滲透 party 相同（PEN1 到 PEN6 已被占用）
const PENETRATION_PARTY = '0000000000000000000000PEN7';

/** 包租案件有已簽完的附件二，轉租案件連到它，契約書已完成，業者取得一次連結。觸發器逐項檢查這些條件。 */
async function seedDelivery(tx: OrgTx, orgId: string): Promise<string> {
  await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'penetration-consent@example.com', '滲透測試包租業者') ON CONFLICT DO NOTHING`, [PENETRATION_PARTY]);
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_PARTY]);
  const [masterId, caseId, contractId, documentId, id] = Array.from({ length: 5 }, () => newUlid());
  await tx.query(
    `INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $3, 'active', 'master_lease', '滲透測試包租案件'), ($2, $3, 'active', 'sublease', '滲透測試轉租案件')`,
    [masterId, caseId, orgId],
  );
  await tx.query(
    `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, 'sublease', 'completed', '{}'::jsonb, '[]'::jsonb, $3)`,
    [contractId, orgId, caseId],
  );
  await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
  await tx.query(LINK_CASE_SQL, [caseId, 'sublet_under', masterId]);
  await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [documentId, orgId, masterId]);
  await tx.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
  await tx.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [documentId]);
  // 碼的雜湊在 control.sublease_consent_link_routes 全域唯一，所以含組織編號。兩個組織各寫一列都要成功
  await tx.query(
    `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, requested_by_party_id, code_hash) VALUES ($1, $2, $3, $7, $4, 'link', $5, $6)`,
    [id, orgId, caseId, documentId, PENETRATION_PARTY, createHash('sha256').update(`penetration-consent:${orgId}`).digest('hex'), contractId],
  );
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.sublease_consent_deliveries': { appendOnly: true, seed: seedDelivery },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.sublease_consent_deliveries': {
    readableBy: [],
    note: '附件二的交付紀錄（#1053）。含次承租人的 email 與連結碼的雜湊，只有主辦組織讀得到。次承租人用免登入連結下載，不讀這張表',
  },
};

const controlTables: Record<string, ControlTableException> = {
  'control.sublease_consent_link_routes': {
    reason:
      '公開的下載入口沒有組織脈絡，靠它由連結碼的雜湊查出組織與交付列（同 control.paper_confirmation_routes）。' +
      '只存雜湊、組織與交付編號。只由 org.sublease_consent_deliveries 的觸發器（定義者）寫入，app_rw 沒有任何權限，只有 org.open_sublease_consent_link 讀',
    appRw: [],
  },
};

export const subleaseConsentDeliveryRls: RlsRegistration = { orgTables, caseScopedReads, controlTables };
