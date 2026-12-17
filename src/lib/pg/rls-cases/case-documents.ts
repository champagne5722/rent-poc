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
const BROKERED_PURPOSE = '居間關係的鏡像：哪一件租賃案件在哪一件委託租賃案件之下。只有觸發器寫入';
const ASSIGNMENT_PURPOSE = '經紀業者替仲介成交的租約指派的自家經紀人。只有 org.assign_broker 寫入';
const registryTables: Record<string, RegistryTableCase> = {
  'registry.case_terms': { purpose: PURPOSE },
  'registry.brokered_cases': { purpose: BROKERED_PURPOSE },
  'registry.brokering_assignments': { purpose: ASSIGNMENT_PURPOSE },
};
const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.brokered_cases': { reason: `${BROKERED_PURPOSE}。app_rw 沒有任何權限，經紀業者只經 org.brokering_tasks 讀自己案件的列` },
  'registry.brokering_assignments': { reason: `${ASSIGNMENT_PURPOSE}。app_rw 沒有任何權限：主辦組織要是能寫，就能把別家的人填進來，再讀那個人的登錄資料` },
  'registry.case_terms': {
    reason: `${PURPOSE}。app_rw 沒有任何權限，讀取只經 registry.case_prerequisites、unit_is_brokered、unit_case_facts 與 case_term_available，函式不回別的組織是誰`,
  },
};

const NO_OBJECT_ID = '參數是案件 ID，不是物件或租賃單位的 ID。跨組織的比對在 case-terms.test.ts';
const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.case_prerequisites': {
    probe: (tx) => tx.query('SELECT * FROM registry.case_prerequisites($1, CURRENT_DATE)', [newUlid()]).then((r) => r.rows),
    reason: `只回呼叫者組織自己的案件的前提：種類與有沒有生效。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回前提的種類與布林。不回前提案件的編號、組織、期間與任何個資（ADR-0112 決議 3）' },
  },
  'registry.brokered_case_org': {
    probe: (tx) => tx.query('SELECT registry.brokered_case_org($1) AS org', [newUlid()]).then((r) => r.rows),
    reason: `只對居間這件租約的經紀業者回組織 ID，其他呼叫者回空值。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回組織 ID，伺服器用它決定說明書的存放位置，不回給畫面' },
  },
  'registry.case_term_available': {
    probe: (tx) => tx.query('SELECT registry.case_term_available($1, CURRENT_DATE, NULL) AS ok', [newUlid()]).then((r) => r.rows),
    reason: `只看呼叫者組織自己的案件，其他案件一律回 true。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回布林：這段期間能不能送簽。不說是哪一家或哪一件案件佔著' },
  },
  'registry.link_brokering_case': {
    probe: (tx) => tx.query('SELECT registry.link_brokering_case($1, CURRENT_DATE) AS linked', [newUlid()]).then((r) => r.rows),
    reason: `只處理呼叫者組織自己的租賃草稿，其他案件一律回 false。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '寫入函式。只回有沒有帶入經紀業者，不回是哪一家' },
  },
  'registry.unlist_expired_master_lease': {
    probe: (tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, now())', [newUlid()]).then((r) => r.rows.length),
    reason: `只處理呼叫者組織自己的包租案件。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '寫入函式，沒有回傳值' },
  },
  'registry.unit_is_brokered': {
    probe: (tx, target) => tx.query('SELECT registry.unit_is_brokered($1, CURRENT_DATE) AS brokered', [target.unitId]).then((r) => r.rows),
    reason: '呼叫者組織沒有持有這個單位時一律回 false，和單位不存在相同',
    disclosure: { kind: 'none', reason: '只回布林：這個單位有沒有生效的委託租賃。屋主與代管業者建立租賃案件時要知道，不回是哪一家經紀業者' },
  },
  'registry.unit_case_facts': {
    probe: (tx, target) => tx.query('SELECT * FROM registry.unit_case_facts($1)', [target.unitId]).then((r) => r.rows),
    reason: '呼叫者組織沒有持有這個單位時回零列，和單位不存在相同',
    disclosure: { kind: 'none', reason: '別的組織的案件只回種類、狀態與迄日，案件編號是空值。不回組織、當事人與任何個資' },
  },
};

export const caseDocumentsRls: RlsRegistration = { orgTables, caseScopedReads, registryTables, definerOnlyTables, registryFunctions };
