// 共有人同意書（MIL-227 資料段一，migration 0105）。
// org.co_owner_consents 只增不改（app_rw 只有 INSERT 與欄位級 SELECT）。object_key 與 sha256 app_rw 讀不到。
// 狀態事件在 registry 表，只經定義者函式。四個 app_rw 能執行的函式在 org schema（上傳、撤下、讀原檔、列出），
// 誰能呼叫、回什麼、為什麼寫在 migration 0105 的註解與 Linear MIL-227 的留言，行為測試在 co-owner-consents.test.ts。
import { newUlid } from '../ulid';
import type { DefinerOnlyTable, OrgTableCase, RegistryTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  'org.co_owner_consents': {
    appendOnly: true,
    async seed(tx, orgId) {
      // 父列：合約。業務鍵 (org_id, contract_id, seq) 的 contract_id 是新的 ULID，seq 固定
      const contractId = newUlid();
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.co_owner_consents
           (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs,
            object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, 1, 'consent_letter', $4, ARRAY[2], ARRAY['滲透測試'], ARRAY['0002'],
                 $5, repeat('a', 64), 1, 'application/pdf', 'penetration.pdf', $6)`,
        [id, orgId, contractId, newUlid(), `org/${orgId}/co-owner-consents/${id}.pdf`, newUlid()],
      );
      return id;
    },
  },
};

const registryTables: Record<string, RegistryTableCase> = {
  'registry.co_owner_consent_resolutions': {
    purpose:
      '共有人同意書不再待核對的事件：撤下（MIL-227 資料段一），之後的通過與退回（資料段二）。一份同意書最多一個事件。上傳下一份必須指向前一份的事件，所以同一份合約同一時間只有一份待核對。只增不改',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.co_owner_consent_resolutions': {
    reason:
      '同意書的事件（MIL-227）。只經 org.withdraw_co_owner_consent 寫入（資料段二加營運者的核對函式），經 org.list_co_owner_consents 讀取狀態。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限。計入門檻只認這張表裡營運者寫的通過事件',
  },
};

export const coOwnerConsentRls: RlsRegistration = { orgTables, registryTables, definerOnlyTables };
