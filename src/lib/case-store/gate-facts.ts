import type { CaseFacts } from '../case-model';
import type { OrgTx } from '../pg/with-tx';

// 案件的跨組織事實（#484）：共有人同意有沒有完成、前提是否生效，與案件的條件（是不是共有、有沒有經紀，#1378）。
// 誰讀得到由資料庫決定（migration 0410 與 0463 的函式說明），這裡不另外篩選。每一支都一次讀多件案件。

/**
 * 每一件案件的共有人同意有沒有完成。看得到案件的人都讀得到，只有布林。
 * - true：達到門檻，或不需要別人同意；契約已簽完也是 true。
 * - false：需要共有人同意而且還沒達到，或出面的屋主不在最新的所有權部上。
 * - null：看不到案件、轉租案件、案件沒有租賃單位，或主辦組織對租賃單位沒有權源（含來源申請已經無效），沒有答案。
 */
export async function loadCoOwnerConsentMet(tx: OrgTx, caseIds: readonly string[]): Promise<Map<string, boolean | null>> {
  const { rows } = await tx.query<{ case_id: string; met: boolean | null }>(
    'SELECT c.id AS case_id, registry.case_co_owner_consent_met(c.id) AS met FROM unnest($1::text[]) AS c(id)',
    [caseIds],
  );
  return new Map(rows.map((r) => [r.case_id, r.met]));
}

/**
 * 每一件案件已連結的前提，與它是否生效。主辦組織、出租人、委託人與受託人讀得到，其他人是空的。
 * 沒有連結與讀不到的案件都不在回傳的 Map 裡。`today` 是台北日期，網站的身分必須傳資料庫的今天。
 */
export async function loadPrerequisites(tx: OrgTx, caseIds: readonly string[], today: string): Promise<Map<string, CaseFacts['prerequisites']>> {
  const { rows } = await tx.query<{ case_id: string; kind: CaseFacts['prerequisites'][number]['link']; effective: boolean }>(
    `SELECT c.id AS case_id, p.kind, p.effective
       FROM unnest($1::text[]) AS c(id) CROSS JOIN LATERAL registry.case_prerequisites(c.id, $2::date) p ORDER BY c.id, p.kind`,
    [caseIds, today],
  );
  const out = new Map<string, CaseFacts['prerequisites']>();
  for (const r of rows) out.set(r.case_id, [...(out.get(r.case_id) ?? []), { link: r.kind, effective: r.effective }]);
  return out;
}

/** 案件的條件（#1378）：租賃單位是不是共有、是不是仲介成交。看不到案件時是 null。 */
export interface CaseConditionFacts {
  coOwned: boolean | null;
  brokered: boolean | null;
}

/**
 * 每一件案件的條件。看得到案件的人（主辦組織與有效的案件成員）讀到相同的答案，只有是或否（migration 0463）：
 * 主辦的業者讀不到所有權部的名單，仍知道是不是共有；經紀業者讀不到前提關係，仍知道是不是仲介成交。
 */
export async function loadCaseConditions(tx: OrgTx, caseIds: readonly string[]): Promise<Map<string, CaseConditionFacts>> {
  const { rows } = await tx.query<{ case_id: string; co_owned: boolean | null; brokered: boolean | null }>(
    'SELECT c.id AS case_id, registry.case_co_owned(c.id) AS co_owned, registry.case_brokered(c.id) AS brokered FROM unnest($1::text[]) AS c(id)',
    [caseIds],
  );
  return new Map(rows.map((r) => [r.case_id, { coOwned: r.co_owned, brokered: r.brokered }]));
}
