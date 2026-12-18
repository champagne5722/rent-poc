import { subjectStateOfContract } from '../case-store/documents';
import type { DocumentSubjectFacts } from '../case-model';
import type { CaseMemberRelation, CaseState, BusinessType } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';
import { BUSINESS_DEFINITIONS } from '../case-model';
import { caseListRowOf, type DbCaseInput } from './db-row';
import type { CaseListRow } from './row';

// 新版案件列表讀資料庫（#911）。看得到的範圍交給資料庫的讀取政策（RLS）：
// 目前組織主辦的案件，加上目前身分是成員（出租人、委託人、受託人等）的別組織案件。這裡不另外篩選。
// 每種資料各一次查詢，不逐案查：案件、標的、成員、文件項目、前提、共有。再交給 `caseListRowOf` 組成列。
// 還讀不到的兩件事（列在 #911）：
// - 共有人同意：資料庫的文件項目只有合約、轉租同意與說明書三種簽署標的，共有人同意（org.co_owner_consents）沒有接到項目的狀態，所以一律當作還沒完成。
// - 別組織主辦的案件的前提是否生效：定義者函式只回主辦組織自己的案件，屋主那一側當作沒有被擋住（見 db-row.ts）。

interface CaseRow {
  id: string;
  org_id: string;
  org_name: string;
  case_kind: string;
  state: CaseState;
  business_type: BusinessType | null;
  title: string;
  term_start: string | null;
  term_end: string | null;
  created_on: string;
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
    `SELECT k.id, k.org_id, o.name AS org_name, k.case_kind, k.state, k.business_type, k.title,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            to_char(k.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS created_on
       FROM org.cases k JOIN control.orgs o ON o.id = k.org_id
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
    `SELECT d.case_id, d.requirement_key, d.completion_method, c.status AS contract_status, o.status AS document_status,
            to_char(c.review_delivered_on, 'YYYY-MM-DD') AS delivered_on
       FROM org.case_documents d
       LEFT JOIN org.contracts c ON c.org_id = d.org_id AND c.id = d.contract_id
       LEFT JOIN org.documents o ON o.org_id = d.org_id AND o.id = d.document_id
      WHERE d.case_id = ANY($1::text[])`,
    [ids],
  );
  // 前提是否生效只有主辦組織讀得到（定義者函式只回判斷結果，不回別組織是誰）
  const { rows: links } = await tx.query<{ case_id: string; kind: 'managed_under' | 'sublet_under' | 'brokered_under'; effective: boolean }>(
    `SELECT k.id AS case_id, p.kind, p.effective
       FROM org.cases k CROSS JOIN LATERAL registry.case_prerequisites(k.id, $1::date) p
      WHERE k.org_id = current_setting('app.org_id', true)`,
    [today],
  );
  const { rows: hostOrg } = await tx.query<{ org_id: string }>(`SELECT current_setting('app.org_id', true) AS org_id`);
  const myOrg = hostOrg[0]?.org_id ?? null;

  // 共有：標的單位的所有權部多於一列，或案件已有共有人同意的項目。所有權部只有持有這個單位的組織讀得到
  const unitIds = [...new Set(targets.flatMap((t) => (t.rental_unit_id ? [t.rental_unit_id] : [])))];
  const { rows: rosters } = unitIds.length
    ? await tx.query<{ unit_id: string; row_count: number }>(
        `SELECT w.unit_id, count(r.row_no)::int AS row_count
           FROM unnest($1::text[]) AS w(unit_id) LEFT JOIN LATERAL registry.get_ownership_roster(w.unit_id) r ON true GROUP BY w.unit_id`,
        [unitIds],
      )
    : { rows: [] };
  const coOwnedUnits = new Set(rosters.filter((r) => r.row_count > 1).map((r) => r.unit_id));

  const targetsBy = group(targets);
  const membersBy = group(members);
  const documentsBy = group(documents);
  const linksBy = group(links);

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
      coOwned: own.some((t) => t.rental_unit_id !== null && coOwnedUnits.has(t.rental_unit_id)) || docs.some((d) => d.requirement_key.endsWith('.co_owner_consent')),
      members: (membersBy.get(c.id) ?? []).map((m) => ({ relation: m.relation, name: m.name })),
      prerequisites: (linksBy.get(c.id) ?? []).map((l) => ({ link: l.kind, effective: l.effective })),
      documents: docs.map((d) => ({
        requirementKey: d.requirement_key,
        completionMethod: d.completion_method,
        state: d.contract_status !== null ? subjectStateOfContract(d.contract_status) : d.document_status,
        deliveredOn: d.delivered_on,
      })),
    };
    return caseListRowOf(input, now);
  });
}
