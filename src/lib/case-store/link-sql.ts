/** 把合約（$2）掛到案件（$1）的契約項目。已有契約項目時改指向新的合約。沒有 import，測試也用它準備資料。 */
export const ATTACH_CONTRACT_SQL = `
  INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id)
  SELECT k.org_id, k.id, k.case_kind || '.contract', 'contract', $2::text FROM org.cases k WHERE k.id = $1
  ON CONFLICT (org_id, case_id, requirement_key) DO UPDATE SET subject_type = 'contract', subject_id = EXCLUDED.subject_id`;

/** 把案件（$1）連到同一個組織的前提案件（$3），關係種類是 $2。 */
export const LINK_CASE_SQL = `
  INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id)
  SELECT k.org_id, k.id, $2::text, $3::text FROM org.cases k WHERE k.id = $1
  ON CONFLICT (org_id, case_id, kind) DO UPDATE SET prerequisite_case_id = EXCLUDED.prerequisite_case_id`;
