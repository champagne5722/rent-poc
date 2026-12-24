// 結束回合與關票前的「高層設計圖」列只查這個對話動過的列（#1346）。
// 相關的列：
//   1. 依據的票是這個對話關過（issue-close）或送過定案留言（decision-comment）的票，關票之前再加上這次要關的票。
//   2. 這個對話改過決策紀錄（doc-edit）時，另加依據的 ADR 在對話開始之後有提交的列。
// 圖冊資料夾在對話開始之後有新提交，或這個對話發佈過圖冊頁面（atlas-publish）時，全部的列都相關。
// 沒有相關的列時，不需要向 GitHub 查任何票。
// 不依賴 Claude Code。時間查詢走 S2-02 的 deps（folderTime、adrTime），測試注入假的。
import { atlasRows } from './atlas-fresh-checks.mjs';

const ticketsOf = (records, kinds) => records.filter((r) => r?.type === 'activity' && kinds.includes(r.kind) && Number.isInteger(r.issue)).map((r) => r.issue);

/**
 * 算這次要查哪些列。回傳 { all, ids, tickets }。
 * all 為真時查全部的列（ids 是 null）。ids 是相關列的編號。tickets 是這次需要留言的票（相關列的依據加上關過的票）。
 * records：這個對話的紀錄。text：圖冊目錄全文。closing：這次關票之前要關的票號。
 */
export async function atlasScope({ records, text, deps, cwd, closing = [] }) {
  const rows = atlasRows(text);
  const activities = records.filter((r) => r?.type === 'activity');
  const sessionMs = Date.parse(records[0]?.ts);
  const closed = [...new Set([...ticketsOf(records, ['issue-close']), ...closing])];
  const related = new Set([...closed, ...ticketsOf(records, ['decision-comment'])]);

  let all = activities.some((a) => a.kind === 'atlas-publish');
  if (!all && Number.isFinite(sessionMs)) {
    const folderMs = await deps.folderTime({ cwd });
    all = Number.isFinite(folderMs) && folderMs >= sessionMs;
  }
  if (all) return { all: true, ids: null, tickets: [...new Set([...closed, ...rows.flatMap((r) => r.basis)])] };

  const docEdited = activities.some((a) => a.kind === 'doc-edit') && Number.isFinite(sessionMs);
  const ids = new Set();
  for (const row of rows) {
    if (row.basis.some((n) => related.has(n))) {
      ids.add(row.id);
      continue;
    }
    if (!docEdited) continue;
    for (const n of row.adrs) {
      const ms = await deps.adrTime({ cwd }, n);
      if (Number.isFinite(ms) && ms >= sessionMs) {
        ids.add(row.id);
        break;
      }
    }
  }
  const tickets = [...new Set([...closed, ...rows.filter((r) => ids.has(r.id)).flatMap((r) => r.basis)])];
  return { all: false, ids, tickets };
}
