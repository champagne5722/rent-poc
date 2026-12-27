import type { OrgTx } from '../pg/with-tx';

// 更正 Email 的紀錄怎麼走（#1475 第三輪）。續約草稿的乙方 Email（src/lib/contracts/tenant-email.ts）與
// 「續約的承租人和上一份是不是同一人」（src/lib/case-store/renewal.ts）共用這一份，不各走一套。
// 更正 Email 會換成新的當事人（replaceTenantMemberEmail），紀錄是 member_replaced 事件：更正前的當事人 → 更正後的當事人。

/** 一筆更正：更正前的當事人 → 更正後的當事人。 */
export interface Correction {
  from: string;
  to: string;
}

/** 不另外比對組織：續約案件和來源案件可能放在不同的組織（#1594），讀不讀得到由讀取政策決定。 */
/** 幾件案件的更正紀錄合在一條時間線上（依發生時間，同一時間依事件編號）。relation 是承租人或共同承租人。 */
export async function loadCorrections(tx: OrgTx, caseIds: readonly string[], relation: 'lessee' | 'co_lessee'): Promise<Correction[]> {
  const { rows } = await tx.query<{ from: string; to: string }>(
    `SELECT payload ->> 'fromPartyId' AS "from", payload ->> 'toPartyId' AS "to" FROM org.case_events
      WHERE case_id = ANY($1::text[]) AND type = 'member_replaced' AND payload ->> 'relation' = $2
      ORDER BY occurred_at, id`,
    [[...caseIds], relation],
  );
  return rows;
}

/**
 * 從 start 照時間順序走一遍更正紀錄：每一筆更正前的人是目前的人時，換成更正後的人。結果是最後一次更正為準的那個人。
 * 只走一遍，一定停下。互相指回（來源 A 改 B，續約 B 改回 A）時，誰的更正比較晚就聽誰的。
 * 性質：結果不會是「被更正掉、之後兩邊都沒有再更正回來」的人（corrections.test.ts 用產生器組合的輸入驗）。
 */
export function followCorrections(start: string, corrections: readonly Correction[]): string {
  let current = start;
  for (const c of corrections) if (c.from === current) current = c.to;
  return current;
}

/**
 * a 與 b 是不是同一人：兩人之間有一串更正紀錄連得起來（不論方向、不論在哪一件案件）。
 * 系統靠 Email 認人，更正 Email 會換成新的當事人，所以只比對當事人編號會把「只更正 Email」當成換人。
 */
export function samePerson(a: string, b: string, corrections: readonly Correction[]): boolean {
  if (a === b) return true;
  const seen = new Set([a]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const { from, to } of corrections) {
      if (seen.has(from) !== seen.has(to)) {
        seen.add(from).add(to);
        changed = true;
      }
    }
  }
  return seen.has(b);
}
