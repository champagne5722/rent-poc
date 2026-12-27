// 案件的標的、前提關係、文件項目與非合約的簽署文件（#855，migration 0310、0311）。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, DefinerOnlyTable, OrgTableCase, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

async function seedCase(tx: OrgTx, orgId: string, caseKind = 'lease', rentalUnitId: string | null = null): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, $3, 'draft', $4, '滲透測試案件', $5)`,
    [id, orgId, caseKind, caseKind === 'lease' ? 'self_managed' : null, rentalUnitId],
  );
  return id;
}

async function seedDocument(tx: OrgTx, orgId: string, caseId: string): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', '{}'::jsonb)`, [id, orgId, caseId]);
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.documents': {
    async seed(tx, orgId) {
      return seedDocument(tx, orgId, await seedCase(tx, orgId, 'master_lease'));
    },
  },
  'org.case_documents': {
    async seed(tx, orgId) {
      const caseId = await seedCase(tx, orgId, 'master_lease');
      const documentId = await seedDocument(tx, orgId, caseId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.case_documents (id, org_id, case_id, requirement_key, subject_type, subject_id) VALUES ($1, $2, $3, 'master_lease.sublease_consent', 'sublease_consent', $4)`,
        [id, orgId, caseId, documentId],
      );
      return id;
    },
  },
  // 守門觸發器先查案件屬不屬於這個組織，所以改 org_id 的錯誤是觸發器的訊息
  'org.case_links': {
    blockedUpdateMessage: /沒有這種前提關係/,
    async seed(tx, orgId) {
      const caseId = await seedCase(tx, orgId, 'sublease');
      const prerequisite = await seedCase(tx, orgId, 'master_lease');
      const id = newUlid();
      await tx.query(`INSERT INTO org.case_links (id, org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, $3, 'sublet_under', $4)`, [id, orgId, caseId, prerequisite]);
      return id;
    },
  },
  'org.case_targets': {
    blockedUpdateMessage: /標的寫入後不得修改/,
    async seed(tx, orgId) {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '滲透測試標的地址']);
      const caseId = await seedCase(tx, orgId, 'lease', unitId);
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.case_targets WHERE case_id = $1', [caseId]);
      return rows[0]!.id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.documents': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '附件二由出租人簽，說明書由出租人與承租人簽。轉租案件的 owner 讀不到',
  },
  'org.case_documents': {
    readableBy: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary'],
    note: '和 org.contracts 相同。轉租案件的 owner 讀不到有哪些文件（P0-09 AC5）',
  },
  'org.case_links': {
    readableBy: ['lessor', 'mandator', 'mandatary'],
    note: '屋主讀得到自己的代管租賃案件連到哪一件委託管理案件。轉租案件的 owner 讀不到包租案件的編號',
  },
  'org.case_targets': {
    readableBy: ['lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'owner', 'practitioner', 'broker'],
    note: '和 org.cases 相同：標的是案件的一部分',
  },
};

const PURPOSE = '每一件有標的的案件，在每一個租賃單位上的種類、狀態與期間，含所有組織。只有觸發器寫入';
const HOLD_PURPOSE = '送簽處理中的案件暫時佔用的期間（#1639），一次送簽在一個租賃單位上一列，含所有組織。只有 org.outbox 的觸發器寫入與刪除';
const LESSEE_PURPOSE = '每一件租賃與轉租案件現在的承租人，與更正 Email 之前的同一人（#1705），只有當事人編號，含所有組織。只有觸發器與 0541 的補資料寫入';
const BROKERED_PURPOSE = '居間關係的鏡像：哪一件租賃案件在哪一件委託租賃案件之下。只有觸發器寫入';
const ASSIGNMENT_PURPOSE = '經紀業者替仲介成交的租約指派的自家經紀人。只有 org.assign_broker 寫入';
const CONSENT_SCOPE_PURPOSE = '每件包租案件最後簽完的附件二，明細表是不是每一列都是「全部」（#1260）。只有觸發器與 0430 的補資料寫入';
const registryTables: Record<string, RegistryTableCase> = {
  'registry.case_terms': { purpose: PURPOSE },
  'registry.case_term_holds': { purpose: HOLD_PURPOSE },
  'registry.case_lessee_parties': { purpose: LESSEE_PURPOSE },
  'registry.master_lease_consent_scopes': { purpose: CONSENT_SCOPE_PURPOSE },
  'registry.brokered_cases': { purpose: BROKERED_PURPOSE },
  'registry.brokering_assignments': { purpose: ASSIGNMENT_PURPOSE },
};
const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.brokered_cases': {
    reason: `${BROKERED_PURPOSE}。app_rw 沒有任何權限，經紀業者只經 org.brokering_tasks 讀自己案件的列；看得到案件的人只經 registry.case_brokered 得到是或否`,
  },
  'registry.brokering_assignments': { reason: `${ASSIGNMENT_PURPOSE}。app_rw 沒有任何權限：主辦組織要是能寫，就能把別家的人填進來，再讀那個人的登錄資料` },
  'registry.case_terms': {
    reason: `${PURPOSE}。app_rw 沒有任何權限，讀取只經 registry.case_prerequisites、unit_case_facts、case_term_available、case_term_conflict、case_term_overlap（#1605）與 caller_master_leases_covering（#1260），函式不回別的組織是誰`,
  },
  'registry.case_term_holds': {
    reason: `${HOLD_PURPOSE}。app_rw 沒有任何權限，比對只經 registry.case_term_overlap 與觸發器，只回重疊的期間與哪一個單位，不回別的組織是誰`,
  },
  'registry.case_lessee_parties': {
    reason: `${LESSEE_PURPOSE}。app_rw 沒有任何權限，只由 registry.holdover_range 與 registry.same_tenant（都不開放給 app_rw）比對是不是同一位承租人，不回任何編號`,
  },
  'registry.master_lease_consent_scopes': {
    reason: `${CONSENT_SCOPE_PURPOSE}。app_rw 沒有任何權限，只由 registry.master_lease_covers_unit（不開放給 app_rw）讀，經 case_prerequisites、unit_case_facts 與 caller_master_leases_covering 只回判斷的結果`,
  },
};

const NO_OBJECT_ID = '參數是案件 ID，不是物件或租賃單位的 ID。跨組織的比對在 case-terms.test.ts';
const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.case_prerequisites': {
    probe: (tx) => tx.query(`SELECT * FROM registry.case_prerequisites($1, (now() AT TIME ZONE 'Asia/Taipei')::date)`, [newUlid()]).then((r) => r.rows),
    reason: `主辦組織，與讀得到 org.case_links 的案件成員（出租人、委託人、受託人）才有列：前提的種類與有沒有生效（#484）。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回前提的種類與布林。不回前提案件的編號、組織、期間與任何個資（ADR-0112 決議 3）' },
  },
  'registry.brokered_case_org': {
    probe: (tx) => tx.query('SELECT registry.brokered_case_org($1) AS org', [newUlid()]).then((r) => r.rows),
    reason: `只對居間這件租約的經紀業者回組織 ID，其他呼叫者回空值。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回組織 ID，伺服器用它決定說明書的存放位置，不回給畫面' },
  },
  'registry.case_co_owned': {
    probe: (tx) => tx.query('SELECT registry.case_co_owned($1) AS r', [newUlid()]).then((r) => r.rows),
    reason: `看得到案件的人（主辦組織與有效的案件成員）才有答案，看不到與不存在都是空值（#1378）。單位讀 org.case_targets 現在的標的（和 org.cases 同一組讀取政策），不讀 registry.case_terms 的鏡像。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '只回布林或空值：租賃單位最新的所有權部是不是兩列以上。不回共有人的人數、姓名、應有部分、登記日期與原因，也不回所有權部與單位的 ID',
    },
  },
  'registry.case_brokered': {
    probe: (tx) => tx.query('SELECT registry.case_brokered($1) AS r', [newUlid()]).then((r) => r.rows),
    reason: `看得到案件的人才有答案，看不到與不存在都是空值（#1378）。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回布林或空值：是不是仲介成交。不回委託租賃案件的編號、經紀業者與經紀人' },
  },
  'registry.case_document_states': {
    probe: (tx) => tx.query('SELECT * FROM registry.case_document_states($1)', [newUlid()]).then((r) => r.rows),
    reason: `看得到案件的人才有列，看不到與不存在都是零列（#1378）。確認看得到之後切換到主辦組織的脈絡讀，讀完還原。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '每個文件項目只回項目鍵、完成方式、合約或文件的狀態與審閱期交付日。不回合約與文件的 ID、合約欄位（當事人、月租金）、檔案與簽署人',
    },
  },
  'registry.caller_master_leases_covering': {
    probe: (tx, target) => tx.query('SELECT * FROM registry.caller_master_leases_covering($1)', [target.unitId]).then((r) => r.rows),
    reason: '只回呼叫者組織自己主辦的包租案件，別的組織的單位、不存在的單位都是零列（#1260）',
    disclosure: { kind: 'none', reason: '只回呼叫者組織自己的包租案件編號。不回別的組織、附件二的內容與任何個資' },
  },
  'registry.case_term_conflict': {
    probe: (tx) => tx.query('SELECT registry.case_term_conflict($1, CURRENT_DATE, NULL) AS c', [newUlid()]).then((r) => r.rows),
    reason: `只看呼叫者組織自己的案件，其他案件一律回空值（#1260）。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回衝突的種類（同一種、租約與包租、整戶或分租單位的轉租）。不說是哪一家或哪一件案件佔著' },
  },
  'registry.case_term_overlap': {
    probe: (tx) => tx.query('SELECT registry.case_term_overlap($1, CURRENT_DATE, NULL) AS o', [newUlid()]).then((r) => r.rows),
    reason: `只看呼叫者組織自己的案件，其他案件一律回空值（#1605）。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '兩份租約或兩份轉租時回案件種類、規則、重疊的期間、整戶或分租單位，與分租單位的房號（規格 #1585：說明寫明哪一個分租單位佔著）。委託與包租的規則只回案件種類與規則。原案件已到期或終止、還沒點交歸還時多一個布林（#1705），不分是到期還是終止；租賃與包租之間、包租與包租之間這時也回整戶或哪一個分租單位（#1710）。別的組織的案件不看承租的是誰，填對 Email 也照樣擋，所以試不出原承租人或原業者。不回案件編號、組織與當事人' },
  },
  'registry.case_term_available': {
    probe: (tx) => tx.query('SELECT registry.case_term_available($1, CURRENT_DATE, NULL) AS ok', [newUlid()]).then((r) => r.rows),
    reason: `只看呼叫者組織自己的案件，其他案件一律回 true。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回布林：這段期間能不能送簽。不說是哪一家或哪一件案件佔著' },
  },
  'registry.link_brokering_case': {
    probe: (tx) => tx.query(`SELECT registry.link_brokering_case($1, (now() AT TIME ZONE 'Asia/Taipei')::date) AS linked`, [newUlid()]).then((r) => r.rows),
    reason: `只處理呼叫者組織自己的租賃草稿，其他案件一律回 false。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '寫入函式。只回有沒有帶入經紀業者，不回是哪一家' },
  },
  'registry.unlist_expired_master_lease': {
    probe: (tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, now())', [newUlid()]).then((r) => r.rows.length),
    reason: `只處理呼叫者組織自己的包租案件。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '寫入函式，沒有回傳值' },
  },
  'registry.unit_case_facts': {
    probe: (tx, target) => tx.query('SELECT * FROM registry.unit_case_facts($1)', [target.unitId]).then((r) => r.rows),
    reason: '呼叫者組織沒有持有這個單位時回零列，和單位不存在相同',
    disclosure: {
      kind: 'none',
      reason:
        '別的組織的案件只回種類、狀態與迄日，案件編號是空值。via 欄（#1260）只回這一列和單位的關係（空值、master_lease_cover、whole_unit、sublet_unit），後兩種只回呼叫者組織自己的轉租案件。不回組織、當事人與任何個資',
    },
  },
};

export const caseDocumentsRls: RlsRegistration = { orgTables, caseScopedReads, registryTables, definerOnlyTables, registryFunctions };
