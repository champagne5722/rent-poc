import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';

// 收款帳戶持有人的候選清單（MIL-187）。
// 持有人是 party，選項來自兩處：本組織的成員，與本組織案件上目前有效的成員。
// - 範圍只到呼叫者自己的組織。org_id 條件寫在查詢裡，不只靠 case_members 的 RLS。
// - 只回顯示名稱與 party ID。email、證號與其他個資不回傳。
// - 顯示名稱是本組織替這個人填的姓名，沒有填過時是本組織自己的合約上的姓名，再沒有才是他的帳號名稱
//   （org.org_party_name，migration 0611）。不直接取 control.parties.display_name：別的組織替同一個人填的姓名不得出現在這裡。
// - 沒有姓名的承租人與共同承租人不在選單裡；listCasesMissingNames 回要去哪幾件案件補填，畫面附上連結。
// - 別的組織的 party、不存在的 party 與格式錯誤的 ID，對呼叫端沒有差別：都不在清單內。
// 這份清單只決定「選單列誰」與「寫入時哪些 party 可以當持有人」。已存在的帳戶沿用原持有人，不重新檢查（見 repository）。

export interface HolderCandidate {
  partyId: string;
  displayName: string;
}

// 兩個來源合併後去重。UNION 會去掉完全相同的列，同一個 party 不論有幾個關係都只出現一次
const CANDIDATES_SQL = `
  SELECT p.id AS party_id, org.org_party_name(p.id) AS display_name
    FROM control.parties p
   WHERE p.id IN (
     SELECT u.party_id
       FROM control.org_memberships m
       JOIN control.users u ON u.id = m.user_id
      WHERE m.org_id = current_setting('app.org_id', true)
     UNION
     SELECT cm.party_id
       FROM org.case_members cm
      WHERE cm.org_id = current_setting('app.org_id', true)
        AND cm.valid_period @> now()
   )`;

/**
 * 依顯示名稱排序，名稱相同時依 party ID，讓清單的順序固定。
 * 沒有姓名的人不列入選單（承租人或共同承租人，主辦組織還沒填姓名）：選單只有名稱可以認人，空白的選項選不出是誰。
 * 在案件成員填了姓名之後就會出現。能不能當持有人（isHolderCandidate）不看姓名。
 */
export async function listHolderCandidates(tx: OrgTx): Promise<HolderCandidate[]> {
  const { rows } = await tx.query<{ party_id: string; display_name: string }>(
    `${CANDIDATES_SQL} ORDER BY 2, p.id`,
  );
  return rows.filter((r) => r.display_name !== '').map((r) => ({ partyId: r.party_id, displayName: r.display_name }));
}

/** 這個 party 能不能當持有人。格式錯誤的 ID 不查資料庫，直接回 false。 */
export async function isHolderCandidate(tx: OrgTx, partyId: string): Promise<boolean> {
  if (!isUlid(partyId)) return false;
  const { rows } = await tx.query(`${CANDIDATES_SQL} AND p.id = $1`, [partyId]);
  return rows.length > 0;
}

export interface CaseMissingNames {
  caseId: string;
  /** 案件名稱，沒有時是 null。 */
  title: string | null;
  /** 這件案件還沒有姓名的承租人與共同承租人人數。 */
  count: number;
}

/**
 * 本組織主辦、還在進行的案件裡，有承租人或共同承租人還沒有姓名的案件。他們不在持有人選單內，要先到案件成員補填。
 * 只列補得了的：結案與放棄的案件不能改成員（結案後的補填另案處理）。最多 20 件，新的在前。
 */
export async function listCasesMissingNames(tx: OrgTx): Promise<CaseMissingNames[]> {
  const { rows } = await tx.query<{ case_id: string; title: string | null; count: number }>(
    `SELECT k.id AS case_id, k.title, count(*)::int AS count
       FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
      WHERE m.org_id = current_setting('app.org_id', true) AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
        AND k.state NOT IN ('closed', 'aborted', 'terminated', 'expired') AND org.org_party_name(m.party_id) = ''
      GROUP BY k.id, k.title ORDER BY k.id DESC LIMIT 20`,
  );
  return rows.map((r) => ({ caseId: r.case_id, title: r.title, count: r.count }));
}
