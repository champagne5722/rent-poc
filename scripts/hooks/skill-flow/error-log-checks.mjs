// S2-09：出錯紀錄，以及回顧之後的檢查（#686，規格 #658）。
// 出錯紀錄是 docs/agents/error-log.md 裡的一張表，每筆八個欄位。
// 檢查的條件：這個對話送出過回顧留言（活動 retro-comment，由 activity.mjs 記）。
// 結束回合時，出錯紀錄必須有一筆以上的「來源的回顧留言」指到那則留言。
// 「指到」的意思：來源欄寫出那則留言的編號（`留言 <編號>` 或網址裡的 `issuecomment-<編號>`）。留言編號查不到時（PostToolUse 的輸出沒有網址），寫出票號（`#<票號>`）就算。
// 不連 GitHub，不依賴 Claude Code。出錯紀錄的讀取可注入，測試不讀 repo。
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './atlas-checks.mjs';
import { capMessage } from './lib.mjs';

export const CHECK_ID = 'S2-09';
export const ERROR_LOG = 'docs/agents/error-log.md';
export const COLUMNS = ['日期', '錯的內容', '類別', '處理方式', '案例的名稱', '同一類第幾次發生', '狀態', '來源的回顧留言'];
export const CATEGORIES = ['沒用對工具', '沒交對證明', '檢查本身的錯', '環境的洞', '不屬於兩種出錯'];
export const HANDLINGS = ['加一道檢查', '加一種證明', '不加，並寫理由'];
export const STATUSES = ['開著', '結案'];
/** 案例還沒寫的記法。「加一道檢查」的案例名稱以它開頭時，不查測試。這種筆的狀態必須是開著。 */
export const NOT_YET = '尚未做';

/**
 * 回顧留言有一行「出錯紀錄：沒有新增」時，這則回顧沒有找到出錯，出錯紀錄不必有一筆指到它。
 * 這一行由主控加在回顧留言裡，不是使用者放行。整行只有這幾個字，後面可以接句號。
 */
export const NO_NEW_ERROR = /^[\s>*\-+]*(?:\*\*)?出錯紀錄(?:\*\*)?\s*[:：]\s*沒有新增\s*[。.]?\s*$/m;

/** 解析出錯紀錄。回傳 { header, rows }。rows 的每一項是 { cells, line }，cells 依 COLUMNS 的順序。 */
export function parseErrorLog(text) {
  const rows = [];
  let header = null;
  const split = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  String(text).split('\n').forEach((l, i) => {
    if (!l.trim().startsWith('|')) return;
    const cells = split(l);
    if (!header) {
      if (cells.join('|') === COLUMNS.join('|')) header = cells;
      return;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) return;
    rows.push({ cells, line: i + 1 });
  });
  return { header, rows };
}

/** 一筆的欄位名稱對照。 */
export function entryOf(row) {
  const [date, what, category, handling, caseName, nth, status, source] = row.cells;
  return { date, what, category, handling, caseName, nth, status, source, line: row.line };
}

/** 「錯的內容」冒號之前的字是同一類錯的名稱。 */
export const groupOf = (what) => String(what).split('：')[0].trim();

/** 來源欄指到哪些留言與票。 */
export function sourcePointers(cell) {
  const ids = new Set();
  const issues = new Set();
  for (const m of String(cell).matchAll(/留言\s*(\d{6,})|issuecomment-(\d+)/g)) ids.add(m[1] ?? m[2]);
  for (const m of String(cell).matchAll(/#(\d+)(?!\d)/g)) issues.add(Number(m[1]));
  return { ids, issues };
}

/**
 * 回顧留言 { issue, commentId? } 有沒有被某一筆指到。
 * 有留言編號時，來源欄必須寫出那個編號。沒有時，來源欄寫出票號就算。
 */
export function pointsTo(entry, comment) {
  const { ids, issues } = sourcePointers(entry.source);
  if (comment.commentId) return ids.has(String(comment.commentId));
  return Number.isInteger(comment.issue) && issues.has(comment.issue);
}

/** 活動紀錄裡這個對話送出過的回顧留言，去掉重複的。 */
export function retroComments(records) {
  const seen = new Map();
  for (const r of records) {
    if (r?.type !== 'activity' || r.kind !== 'retro-comment') continue;
    const key = r.commentId ? `c${r.commentId}` : `i${r.issue ?? '?'}`;
    if (!seen.has(key)) seen.set(key, { issue: Number.isInteger(r.issue) ? r.issue : null, commentId: r.commentId ? String(r.commentId) : null, ...(r.noNewError === true ? { noNewError: true } : {}) });
  }
  return [...seen.values()];
}

const describe = (c) => (c.commentId ? `${c.issue != null ? `#${c.issue} ` : ''}留言 ${c.commentId}` : c.issue != null ? `#${c.issue} 的回顧留言` : '回顧留言');

export function missingMessage(comments, { unreadable = false } = {}) {
  const list = comments.map(describe).join('、');
  const how = comments.map((c) => (c.commentId ? `\`${c.issue != null ? `#${c.issue} ` : ''}留言 ${c.commentId}\`` : `\`#${c.issue ?? '<票號>'}\``)).join('、');
  return [
    `結束回合被擋下（S2-09，出錯紀錄）：這個對話送出了回顧留言（${list}），出錯紀錄 ${ERROR_LOG} ${unreadable ? '讀不到' : '沒有一筆的「來源的回顧留言」指到它'}。`,
    `補法：在 ${ERROR_LOG} 的表格加一筆，八個欄位都填（${COLUMNS.join('、')}）。「來源的回顧留言」寫 ${how}。同一類錯再發生時，把舊的那一筆的狀態改回「開著」。`,
    '這次回顧沒有找到出錯時，在回顧留言加一行「出錯紀錄：沒有新增」，補在留言之後重新送出。',
  ];
}

/**
 * 建 S2-09。readLog({ cwd })：回傳出錯紀錄全文。
 * 結束回合時，這個對話送出過的每一則回顧留言，都必須有一筆指到它。
 */
export function createErrorLogCheck({ readLog = ({ cwd }) => fs.readFileSync(path.join(repoRoot(cwd), ERROR_LOG), 'utf8') } = {}) {
  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      const all = retroComments(ctx.records());
      if (all.length === 0) return { violation: false, reason: 'no-retro-comment' };
      const comments = all.filter((c) => !c.noNewError);
      if (comments.length === 0) return { violation: false, reason: 'no-new-error-declared' };
      const cwd = event.cwd || process.cwd();
      let text;
      try {
        text = readLog({ cwd });
      } catch (e) {
        if (e?.code !== 'ENOENT') throw e;
        return { violation: true, reason: 'error-log-missing', message: capMessage(missingMessage(comments, { unreadable: true })) };
      }
      const entries = parseErrorLog(text).rows.map(entryOf);
      const missing = comments.filter((c) => !entries.some((e) => pointsTo(e, c)));
      if (missing.length === 0) return { violation: false, reason: 'logged' };
      return { violation: true, reason: 'retro-not-in-error-log', message: capMessage(missingMessage(missing)) };
    },
  };
}
