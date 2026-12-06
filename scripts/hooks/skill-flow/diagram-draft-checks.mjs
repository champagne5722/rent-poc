// R-04：草案圖的全文或來源檔路徑必須在票上（#673，規格 #658「R-04，草案圖在票上」）。
// 主控結束回合時，程式查這個對話做過的兩件事（活動紀錄，見 activity.mjs）：
//   1. 派工單含 diagram-design 與票號（活動 diagram-dispatch）。
//      那張票必須有一則留言含圖上的全部文字，或含 repo 內存在的來源檔路徑。
//      前景派工在工人做完時就記下。背景派工要等到工人回報完成（活動 worker-done）才查，否則主控等工人時就被擋。
//   2. 送出定案留言（活動 decision-comment，含票號）。
//      最後一筆合格答案是「畫，不放圖冊」時，定案留言必須寫出存在的 repo 內圖檔路徑。
// 不依賴 Claude Code。檢查是 { id, evaluate }，交給 runCheck。GitHub 查詢與檔案存在的查詢可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { findAnswer, ghFetchComments, isDecisionComment } from './atlas-checks.mjs';
import { defaultRepoRoots } from './diagram-source-checks.mjs';
import { capMessage } from './lib.mjs';

export const CHECK_ID = 'R-04';
/** 圖的檔案副檔名：來源檔與匯出檔。 */
const DIAGRAM_EXT = 'html?|svg|png|pdf|drawio|excalidraw|mmd';
const PATH_RE = new RegExp(`(?<![\\w./:~-])((?:\\./)?[\\w.-]+(?:/[\\w.-]+)*\\.(?:${DIAGRAM_EXT}))(?![\\w])`, 'gi');
// 標記：含「圖」並以「的全文」結尾的短語，例如「圖的全文：」「## 選項圖（草案）的全文」。標記後面是冒號，或整行只有標記。
const FULL_TEXT_LABEL = /^[\s>*#-]*(?:\*\*)?[^\n：:]{0,40}圖[^\n：:]{0,40}的全文(?:\*\*)?\s*([:：]?)(.*)$/;
/** 「圖的全文」標記後面至少要有幾行內容。 */
export const FULL_TEXT_MIN_LINES = 3;

/** 從留言取出 repo 內的相對路徑（圖檔的副檔名）。網址、絕對路徑與 ~ 開頭的路徑不算。 */
export function extractRepoPaths(text) {
  const out = [];
  for (const m of String(text).matchAll(PATH_RE)) {
    const rel = m[1].replace(/^\.\//, '');
    if (!rel.split('/').includes('..') && !out.includes(rel)) out.push(rel);
  }
  return out;
}

/** 留言有沒有一行「…圖…的全文」標記（冒號結尾、標題或單獨一行），後面至少 3 行非空白內容。程式不查文字是不是真的是圖上的全部。 */
export function hasFullText(body) {
  const lines = String(body).split('\n');
  const parse = (l) => {
    const m = l.match(FULL_TEXT_LABEL);
    return m && (m[1] || !m[2].trim()) ? m[2].trim() : null;
  };
  const at = lines.findIndex((l) => parse(l) !== null);
  if (at < 0) return false;
  const first = parse(lines[at]);
  const rest = [first, ...lines.slice(at + 1)].filter((l) => l.trim() && !/^\s*```/.test(l));
  return rest.length >= FULL_TEXT_MIN_LINES;
}

/** 這個對話要查哪些票。回傳 { dispatched: Set, decided: Set }。背景派工要等 worker-done 才算。 */
export function collectTickets(records) {
  const dispatched = new Set();
  const decided = new Set();
  let waiting = [];
  for (const r of records) {
    if (r?.type !== 'activity') continue;
    if (r.kind === 'diagram-dispatch' && Number.isInteger(r.issue)) {
      if (r.background) waiting.push(r.issue);
      else dispatched.add(r.issue);
    } else if (r.kind === 'worker-done') {
      for (const n of waiting) dispatched.add(n);
      waiting = [];
    } else if (r.kind === 'decision-comment' && Number.isInteger(r.issue)) decided.add(r.issue);
  }
  return { dispatched, decided };
}

const defaultFileExists = (rel, { cwd }) => defaultRepoRoots(cwd).some((root) => fs.existsSync(path.join(root, rel)));

/**
 * 建 R-04。fetchComments(number, { cwd })：回傳留言陣列，查不到丟 GithubUnavailable。
 * fileExists(相對路徑, { cwd })：檔案在 repo 裡是否存在。
 */
export function createDiagramDraftCheck({ fetchComments = ghFetchComments, fileExists = defaultFileExists } = {}) {
  // 同一組檢查內，同一張票只查一次。結束回合的 hook 每次是新的行程，試跑才會多次用到。
  const memo = new Map();
  const comments = async (n, opts) => {
    // 查不到時也記住失敗，同一組檢查不重試（每次重試最多等 4 秒）
    if (!memo.has(n)) memo.set(n, Promise.resolve().then(() => fetchComments(n, opts)));
    return memo.get(n);
  };
  const evaluate = async (event, ctx) => {
    if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
    const cwd = event.cwd || process.cwd();
    const { dispatched, decided } = collectTickets(ctx.records());
    const tickets = [...new Set([...dispatched, ...decided])].sort((a, b) => a - b);
    if (tickets.length === 0) return { violation: false, reason: 'not-applicable' };
    const problems = [];
    for (const n of tickets) {
      const ticketComments = await comments(n, { cwd });
      const latest = [...ticketComments].reverse().find((c) => isDecisionComment(c) && findAnswer(c.body));
      const answer = latest ? findAnswer(latest.body).answer : null;
      if (dispatched.has(n) && answer !== 'none') {
        const ok = ticketComments.some((c) => hasFullText(c.body ?? '') || extractRepoPaths(c.body ?? '').some((p) => fileExists(p, { cwd })));
        if (!ok) {
          problems.push({
            reason: 'no-draft-evidence',
            message: [
              `結束回合被擋下（R-04）：#${n} 派過畫圖的工人，但票上沒有圖的全文，也沒有存在的來源檔路徑。缺其中一項。`,
              `補法：把來源檔放進 docs/diagrams/drafts/${n}/，在 #${n} 留言寫出路徑（例如 \`docs/diagrams/drafts/${n}/<檔名>.html\`）。或留言寫一行「圖的全文：」，後面貼出圖上的全部文字（至少 ${FULL_TEXT_MIN_LINES} 行）。`,
            ].join('\n'),
          });
          continue;
        }
      }
      if (answer === 'draw-no-atlas') {
        const paths = extractRepoPaths(latest.body);
        if (paths.length === 0) {
          problems.push({
            reason: 'decided-no-path',
            message: [`結束回合被擋下（R-04）：#${n} 的定案留言答「畫，不放圖冊」，但沒有圖檔在 repo 內的路徑。`, `補法：把圖放進 docs/diagrams/decided/${n}/，在定案留言寫出圖檔路徑。`].join('\n'),
          });
        } else if (!paths.some((p) => fileExists(p, { cwd }))) {
          problems.push({
            reason: 'decided-path-missing',
            message: [`結束回合被擋下（R-04）：#${n} 的定案留言寫的圖檔路徑在 repo 裡不存在：${paths.map((p) => `\`${p}\``).join('、')}。`, `補法：把圖檔放到那個路徑，或把留言的路徑改成圖檔實際的位置（docs/diagrams/decided/${n}/）。`].join('\n'),
          });
        }
      }
    }
    if (problems.length > 0) return { violation: true, reason: problems[0].reason, message: capMessage(problems.map((p) => p.message)) };
    return { violation: false, reason: 'all-ok' };
  };
  return { id: CHECK_ID, evaluate };
}
