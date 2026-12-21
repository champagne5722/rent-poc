// 共有人同意書（MIL-227 資料段一，migration 0100_co_owner_consents；資料段二甲，migration 0100_co_owner_consents；資料段二丙，migration 0100_co_owner_consents）。
// 同意書能綁申請加租賃單位（request_id、rental_unit_id，contract_id 可為空，subject_id 是產生欄位）。表的 RLS 與欄位權限：
// 新欄位不在 app_rw 能 SELECT 的欄位清單。業者的 registry.practice_co_owner_consent_met 仍然只回布林，行為測試在 co-owner-consent-request.test.ts。
// org.co_owner_consents 只增不改（app_rw 只有 INSERT 與欄位級 SELECT）。object_key 與 sha256 app_rw 讀不到。
// 狀態事件在 registry 表，只經定義者函式。四個 app_rw 能執行的函式在 org schema（上傳、撤下、讀原檔、列出），
// 誰能呼叫、回什麼、為什麼寫在 migration 0100_co_owner_consents 的註解與 Linear MIL-227 的留言，行為測試在 co-owner-consents.test.ts。
import { newUlid } from '../ulid';
import type { DefinerOnlyTable, OrgTableCase, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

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
      '共有人同意書不再待核對的事件：撤下（MIL-227 資料段一），通過與退回（資料段二甲，只有營運者能寫，表的 CHECK 擋下其他寫入者）。一份同意書最多一個事件。上傳下一份必須指向前一份的事件，所以同一份合約同一時間只有一份待核對。只增不改',
  },
  'registry.co_owner_consent_endings': {
    purpose: '共有人同意書通過之後失效的事件（共有人撤回同意，資料段二甲）：固定原因碼、當事人通知平台的日期、失效當下的合約狀態。一份同意書最多一個。外鍵只能指向通過事件。只增不改',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.co_owner_consent_resolutions': {
    reason:
      '同意書的事件（MIL-227）。撤下只經 org.withdraw_co_owner_consent 寫入，通過與退回只經 registry.decide_co_owner_consent 寫入（營運者），經 org.list_co_owner_consents 讀取狀態。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限。計入門檻只認這張表裡營運者寫的通過事件，核對結果不齊的通過事件也不計入',
  },
  'registry.co_owner_consent_endings': {
    reason:
      '同意書失效的事件（MIL-227 資料段二甲）。只經 registry.end_co_owner_consent 寫入（營運者），經 org.list_co_owner_consents 讀取狀態。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限。有失效事件的同意書不計入門檻',
  },
};

const OPERATOR_IN_ORG = '營運者專用：app.operator_id 必須是平台組織的成員（registry.assert_platform_operator），而且在登錄方組織的 operator 脈絡內。組織成員、承租人、業者與沒有 operator 脈絡的呼叫會被拒（42501）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.check_co_owner_consent_for_contract': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [unitId]),
    reason:
      '送簽前以合約檢查共有人的同意門檻（MIL-227 資料段二甲）。出面簽約的組織取自呼叫者的 app.org_id，不收組織參數，也不收涵蓋的列。合約不是呼叫者組織的、不是租賃合約或沒有物件時回 {"status":"not_applicable"}，與合約不存在逐位元相同，所以別的組織（含同物件的其他共有人）看不到這份合約有沒有同意書。計入的列只認營運者寫的通過事件，由函式自己用惰性對應算出。只讀，不取鎖。探測傳租賃單位 ID（不是合約 ID），結果與隨機 ID 相同',
    disclosure: {
      kind: 'none',
      reason:
        '回 jsonb，形狀與 registry.check_co_owner_consent 相同：status、共有的類型、出面簽約人的列號、是否達標、人數與應有部分的差距，以及候選的列（列號、遮罩姓名、應有部分）。遮罩姓名是呼叫者本來就讀得到的名單。同意書的資料只讀呼叫者自己組織的，結果只影響達標與差距，不回任何組織、節點、同意書、檔案、營運者的 ID。其他共有人在不在平台上，回應逐位元相同。不含證號、email、統編與執業人員資料',
    },
  },
  'registry.co_owner_consent_summary': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.co_owner_consent_summary($1) AS r', [unitId]),
    reason:
      '屋主端的同意人數與應有部分合計（MIL-227 資料段二甲）。呼叫者必須是組織的 admin 或 staff，或平台營運者，其他被拒（42501）。合約不是呼叫者組織的回 {"status":"not_applicable"}，與合約不存在相同。探測傳租賃單位 ID，結果與隨機 ID 相同',
    disclosure: {
      kind: 'none',
      reason:
        '只回人數與分數：已核對的共有人數、同意的人數與應有部分合計、所有權部的列數、人數門檻、是否達標。不回遮罩姓名、列號、候選的列與任何組織、節點、同意書、所有權部的 ID。其他共有人在不在平台上，回應逐位元相同',
    },
  },
  'registry.case_co_owner_consent_met': {
    probe: (tx) => tx.query('SELECT registry.case_co_owner_consent_met($1) AS r', [newUlid()]).then((r) => r.rows),
    reason:
      '以案件讀共有人同意有沒有完成（#484）。看得到案件的人（主辦組織與有效的案件成員）才有答案，看不到與不存在都是空值。參數是案件 ID，不是物件或租賃單位的 ID。跨組織與跨角色的測試在 co-owner-consent-review.test.ts 與 co-owner-consent-request.test.ts',
    disclosure: { kind: 'none', reason: '只回布林或空值。不回人數、應有部分、姓名、列號、有沒有上傳同意書，也不回組織與申請' },
  },
  'registry.co_owner_consent_review_item': {
    probe: null,
    reason: '營運者專用，app.org_id 必須是平台組織且 app.operator_id 是平台組織的成員（registry.assert_operator）。項目 ID 是不可猜的 ULID，沒有可探測的別人的 ID（MIL-227）',
    disclosure: {
      kind: 'none',
      reason: '營運者專用。回項目狀態與結案原因、同意書 ID、登錄方組織 ID 與名稱。不含合約、檔案、遮罩姓名與所有權部',
    },
  },
  'registry.preview_co_owner_consent': {
    probe: null,
    reason: OPERATOR_IN_ORG + '。同意書 ID 是不可猜的 ULID，別的組織的同意書被 RLS 擋掉，與不存在相同（MIL-227）',
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的唯讀預覽。回同意書種類、序號、狀態、重驗問題碼、物件地址，以及涵蓋的每一筆：上傳當時的列號、現在的列號、遮罩姓名、登記次序與現在的應有部分。遮罩姓名是營運者本來就看得到的名單。不回檔案 key、SHA-256、組織、節點、營運者與所有權部的 ID。不寫任何表',
    },
  },
  'registry.decide_co_owner_consent': {
    probe: null,
    reason: OPERATOR_IN_ORG + '。判定人取自交易脈絡，沒有參數可以傳入。需要審核項目存在：app_rw 直接 INSERT 的同意書沒有項目，判不了（MIL-227）',
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的寫入函式。只回結果代碼與一個 detail（通過條件沒滿足的項目名稱），不含任何組織、同意書、姓名與檔案的資料。退回原因是固定碼，不收自由文字。稽核事件的 payload 只放合約 ID、種類、原因碼、涵蓋的列數與範本版本',
    },
  },
  'registry.end_co_owner_consent': {
    probe: null,
    reason: OPERATOR_IN_ORG + '。失效人取自交易脈絡，原因是固定碼，請求日期不得晚於今天（臺北時間）（MIL-227）',
    disclosure: {
      kind: 'none',
      reason: '營運者專用的寫入函式。只回結果代碼與合約是否已簽約，不含任何組織、同意書、姓名與檔案的資料。稽核事件的 payload 只放合約 ID、原因碼與合約狀態',
    },
  },
};

const registryFunctionsRequest: Record<string, RegistryFunctionCase> = {
  'registry.request_co_owner_consent_summary': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.request_co_owner_consent_summary($1, $2) AS r', [newUlid(), unitId]),
    reason:
      '屋主端的同意人數與應有部分合計，申請版本（MIL-227 資料段二丙）。呼叫者必須是組織的 admin 或 staff，或平台營運者，其他被拒（42501）。申請不是呼叫者組織的（業者、別的屋主組織）、不存在或不含這個租賃單位，一律回 {"status":"not_applicable"}，三者逐位元相同。探測傳隨機的申請 ID，結果與別人的申請相同',
    disclosure: {
      kind: 'none',
      reason:
        '只回人數與分數：已核對的共有人數、同意的人數與應有部分合計、所有權部的列數、人數門檻、是否達標。不回遮罩姓名、列號、候選的列與任何組織、節點、申請、同意書、所有權部的 ID。業者呼叫得到 not_applicable，所以業者讀不到屋主的同意狀態。其他共有人在不在平台上，回應逐位元相同',
    },
  },
};

export const coOwnerConsentRls: RlsRegistration = {
  orgTables,
  registryTables,
  registryFunctions: { ...registryFunctions, ...registryFunctionsRequest },
  definerOnlyTables,
};
