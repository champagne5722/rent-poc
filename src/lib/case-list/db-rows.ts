import type { CaseEndSource } from '../case-end-source';
import { subjectStateOfContract } from '../case-store/documents';
import { loadCaseConditions, loadCoOwnerConsentMet, loadPrerequisites } from '../case-store/gate-facts';
import type { DocumentSubjectFacts } from '../case-model';
import type { CaseMemberRelation, CaseState, BusinessType } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';
import { BUSINESS_DEFINITIONS } from '../case-model';
import { caseListRowOf, type DbCaseInput } from './db-row';
import type { CaseListRow } from './row';

// 新版案件列表讀資料庫（#911）。看得到的範圍交給資料庫的讀取政策（RLS）：
// 目前組織經手的案件（含資料放在別的組織、委託結束後由自己接手的），加上目前身分是成員（出租人、委託人、受託人等）的別組織案件。這裡不另外篩選。
// 每種資料各一次查詢，不逐案查：案件、標的、成員、文件項目、前提、條件。再交給 `caseListRowOf` 組成列。
// 共有人同意有沒有完成、前提是否生效、是不是共有與有沒有經紀，由 `case-store/gate-facts.ts` 讀（#484、#1378）：看得到案件的人只得到布林。
// 文件項目的狀態由 registry.case_document_states 讀（#1378）：看得到案件的人讀到和主辦組織相同的狀態，不含合約內容與 ID。
// 所以同一件案件的進度與文件項目，主辦組織與案件成員讀到的相同。
// 別組織主辦的案件，承租人與轉租案件的屋主讀不到前提，當作沒有被擋住（見 db-row.ts）。

interface CaseRow {
  id: string;
  /** 今天的經手方（ADR-0122），不是資料所在的組織。主辦的名稱與 isHost 都看它。 */
  org_id: string;
  org_name: string;
  case_kind: string;
  state: CaseState;
  business_type: BusinessType | null;
  title: string;
  term_start: string | null;
  term_end: string | null;
  created_on: string;
  end_source: CaseEndSource | null;
}

const group = <T extends { case_id: string }>(rows: readonly T[]) => {
  const map = new Map<string, T[]>();
  for (const row of rows) map.set(row.case_id, [...(map.get(row.case_id) ?? []), row]);
  return map;
};

/** 目前身分看得到的全部案件（含已結束；預設檢視由列表元件過濾），新的在前。 */
export async function loadCaseListRows(tx: OrgTx, now: Date): Promise<CaseListRow[]> {
  const today = taipeiDateOf(now);
  const { rows: cases } = await tx.query<CaseRow>(
    `SELECT k.id, h.org_id, o.name AS org_name, k.case_kind, k.state, coalesce(k.handled_as, k.business_type) AS business_type, k.title,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            to_char(k.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS created_on,
            CASE WHEN h.org_id = current_setting('app.org_id', true) THEN org.case_end_source(k.org_id, k.id) END AS end_source
       FROM org.cases k
       CROSS JOIN LATERAL (SELECT org.case_handler(k.org_id, k.id) AS org_id OFFSET 0) h
       JOIN control.orgs o ON o.id = h.org_id
      ORDER BY k.id DESC`,
  );
  // 業務定義還沒有的案件種類（資料庫先於程式）不列，免得整頁壞掉
  if (cases.length === 0) return [];
  const ids = cases.map((c) => c.id);

  const { rows: targets } = await tx.query<{ case_id: string; rental_unit_id: string | null }>(
    'SELECT case_id, rental_unit_id FROM org.case_targets WHERE case_id = ANY($1::text[])',
    [ids],
  );
  const { rows: members } = await tx.query<{ case_id: string; relation: CaseMemberRelation; name: string | null }>(
    `SELECT m.case_id, m.relation, p.display_name AS name
       FROM org.case_members m LEFT JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = ANY($1::text[]) AND m.valid_period @> now() ORDER BY m.id`,
    [ids],
  );
  const { rows: documents } = await tx.query<{
    case_id: string;
    requirement_key: string;
    completion_method: 'online' | 'paper' | 'auto';
    contract_status: string | null;
    document_status: DocumentSubjectFacts['state'] | null;
    delivered_on: string | null;
  }>(
    `SELECT c.id AS case_id, s.requirement_key, s.completion_method, s.contract_status, s.document_status,
            to_char(s.delivered_on, 'YYYY-MM-DD') AS delivered_on
       FROM unnest($1::text[]) AS c(id) CROSS JOIN LATERAL registry.case_document_states(c.id) s`,
    [ids],
  );
  const prerequisitesBy = await loadPrerequisites(tx, ids, today);
  const consentMetBy = await loadCoOwnerConsentMet(tx, ids);
  // 共有與有經紀：看得到案件的人讀到相同的是或否（#1378）。業者仍讀不到所有權部的名單
  const conditionsBy = await loadCaseConditions(tx, ids);
  const { rows: hostOrg } = await tx.query<{ org_id: string }>(`SELECT current_setting('app.org_id', true) AS org_id`);
  const myOrg = hostOrg[0]?.org_id ?? null;

  const targetsBy = group(targets);
  const membersBy = group(members);
  const documentsBy = group(documents);

  return cases.filter((c) => c.case_kind in BUSINESS_DEFINITIONS).map((c) => {
    const own = targetsBy.get(c.id) ?? [];
    const docs = documentsBy.get(c.id) ?? [];
    const input: DbCaseInput = {
      id: c.id,
      hostName: c.org_name,
      isHost: c.org_id === myOrg,
      caseKind: c.case_kind,
      state: c.state,
      businessType: c.business_type,
      title: c.title,
      termStart: c.term_start,
      termEnd: c.term_end,
      createdOn: c.created_on,
      targetCount: own.length,
      // 共有：標的單位最新的所有權部多於一列，或案件已有共有人同意的項目
      coOwned: conditionsBy.get(c.id)?.coOwned === true || docs.some((d) => d.requirement_key.endsWith('.co_owner_consent')),
      brokered: conditionsBy.get(c.id)?.brokered === true,
      members: (membersBy.get(c.id) ?? []).map((m) => ({ relation: m.relation, name: m.name })),
      coOwnerConsentMet: consentMetBy.get(c.id) ?? null,
      prerequisites: prerequisitesBy.get(c.id) ?? [],
      documents: docs.map((d) => ({
        requirementKey: d.requirement_key,
        completionMethod: d.completion_method,
        state: d.contract_status !== null ? subjectStateOfContract(d.contract_status) : d.document_status,
        deliveredOn: d.delivered_on,
      })),
    };
    return { ...caseListRowOf(input, now), endSource: c.end_source };
  });
}
