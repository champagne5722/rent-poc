// 定案留言查做了什麼（#665，規格 #658 S1-03、S1-04、S1-05）。
// 定案留言是票上以「【定案】」開頭的留言。三條檢查在送出之前執行，由 checkpoint-gate.mjs 呼叫 runFinalCommentChecks。
//   S1-03：載入 grilling 或 grill-with-docs 之後，必須有一次以上使用者的回覆。
//   S1-04：這個對話改過術語表或決策紀錄，或留言有「文件」段寫出不需要改與理由。
//   S1-05：票或它的上層票是產品地圖時，必須載入過 grill-with-docs。不屬於產品的地圖清單在對照表的 nonProductMaps。
// 每條有自己的狀態（對照表 checks），照 check-lib.mjs 的 runCheck 執行：出錯、逾時、查不到 GitHub 一律放行並留紀錄。
// 使用者的回覆與文件的修改取自活動紀錄（activity.mjs）。程式只查有沒有回覆、有沒有那一段，不查內容對不對。
import { runCheck, GithubUnavailable } from './check-lib.mjs';
import { commentBodyHead, detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { REPLY_KINDS } from './activity.mjs';
import { DEFAULT_REPO, isMapIssue } from './completion-checks.mjs';
import { fetchTicketWithGh } from './precondition-lib.mjs';

export const FINAL_MARKER = '【定案】';
export const GRILL_SKILLS = ['grilling', 'grill-with-docs'];
const EXPLAIN = '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。補上之後必須整個指令重做。';

/** 留言指令的票號。找不到回傳 null。 */
export function issueNumberOf(command) {
  const text = String(command);
  const api = text.match(/issues\/(\d+)\/comments/);
  if (api) return Number(api[1]);
  const m = text.match(/\bissue\s+comment\b([\s\S]*)/);
  if (!m) return null;
  // 內文旗標之後的字不算，避免把內文裡的數字當成票號
  const before = m[1].split(/\s(?:--body|-b|--body-file|-F)\b/)[0];
  for (const token of before.split(/\s+/)) {
    const url = token.match(/\/issues\/(\d+)/);
    if (url) return Number(url[1]);
    const n = token.match(/^#?(\d+)$/);
    if (n) return Number(n[1]);
  }
  return null;
}

/** 這次工具呼叫裡的定案留言。回傳 [{ issue, body }]。內文讀不到的留言無從判斷，不算。 */
export function finalCommentOps(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  let ops;
  try {
    ops = findOperations(command, detectCheckpoint, { cwd });
  } catch {
    const kind = detectCheckpoint(command);
    ops = kind ? [{ kind, text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
  const found = [];
  for (const op of ops) {
    if (op.kind !== 'comment') continue;
    const body = commentBodyHead(op.text, { cwd: op.cwd, heredoc: op.heredoc, written: op.written, limit: Infinity });
    if (typeof body === 'string' && body.startsWith(FINAL_MARKER)) found.push({ issue: issueNumberOf(op.text), body });
  }
  return found;
}

const DOC_HEADING = /^\s*(?:#{1,6}\s+)?(?:\*\*)?文件(?:\*\*)?(?:\s*[:：]\s*(?:\*\*)?(.*))?$/;
const NEXT_SECTION = /^\s*(?:#{1,6}\s|\*\*[^*]+\*\*)/;

/** 留言的「文件」段全文。標題、粗體標籤與「文件：」同行寫法都認。沒有這一段回傳 null。 */
export function docSection(body) {
  const lines = String(body).split('\n');
  const i = lines.findIndex((l) => DOC_HEADING.test(l));
  if (i < 0) return null;
  const parts = [lines[i].match(DOC_HEADING)[1] ?? ''];
  for (const line of lines.slice(i + 1)) {
    if (NEXT_SECTION.test(line)) break;
    parts.push(line);
  }
  return parts.join('\n').trim();
}

const NO_CHANGE = /不需要(?:修)?改|不用(?:修)?改|不必(?:修)?改|無需(?:修)?改|沒有需要(?:修)?改|不改/;
const REASON = /因為|理由|原因|由於/;
/** 「文件」段寫了不需要改與理由。 */
export const docReasonGiven = (section) => typeof section === 'string' && NO_CHANGE.test(section) && REASON.test(section);

const nonProductNumbers = (map) => (map?.nonProductMaps ?? []).map((m) => Number(m?.number));

const defaultLookup = (n) => fetchTicketWithGh(DEFAULT_REPO, n);

/** 三道檢查。lookupIssue(number) 回傳 { number, labels, parent: { number, labels } | null }，查不到回傳 null。測試注入假的。 */
export function createFinalCommentChecks({ lookupIssue = defaultLookup } = {}) {
  /** 對每則定案留言各判斷一次，回傳第一個違規。 */
  const each = async (event, ctx, judge) => {
    const ops = finalCommentOps(event);
    if (ops.length === 0) return { violation: false, reason: 'not-final-comment' };
    for (const op of ops) {
      const v = await judge(op);
      if (v.violation) return v;
    }
    return await judge(ops[0]);
  };

  const s103 = {
    id: 'S1-03',
    evaluate: (event, ctx) =>
      each(event, ctx, () => {
        if (ctx.loadUnreadable()) return { violation: false, reason: 'load-log-unreadable' };
        const records = ctx.records();
        const first = records.findIndex((r) => r.type === 'load' && GRILL_SKILLS.includes(r.skill));
        if (first < 0) return { violation: false, reason: 'not-loaded' };
        if (records.slice(first + 1).some((r) => r.type === 'activity' && REPLY_KINDS.includes(r.kind))) return { violation: false, reason: 'user-replied' };
        return {
          violation: true,
          reason: 'no-user-reply',
          message: [
            '定案留言被擋下（S1-03）：載入 grilling 或 grill-with-docs 之後，還沒有使用者的回覆。',
            '缺少：載入之後使用者親自送出的提示，或使用者對提問工具的回答。',
            '補法：把問題問給使用者，等使用者回覆，再送出定案留言。轉送的訊息與子代理的回報不算回覆。',
            EXPLAIN,
          ].join('\n'),
        };
      }),
  };

  const s104 = {
    id: 'S1-04',
    evaluate: (event, ctx) =>
      each(event, ctx, (op) => {
        if (ctx.records().some((r) => r.type === 'activity' && r.kind === 'doc-edit')) return { violation: false, reason: 'doc-edited' };
        if (docReasonGiven(docSection(op.body))) return { violation: false, reason: 'doc-reason-given' };
        return {
          violation: true,
          reason: 'no-doc-change-or-reason',
          message: [
            '定案留言被擋下（S1-04）：這個對話沒有改過術語表或決策紀錄，留言也沒有寫出不改的理由。',
            '缺少：下面兩項的其中一項。',
            '補法一：定案涉及用詞或決策時，改 GLOSSARY.md 或 docs/adr/ 的檔案，再送出留言。',
            '補法二：在留言加一段標題為「文件」的內容，寫出不需要改，並寫出理由（例如「不需要改術語表與決策紀錄，因為沒有新詞」）。',
            EXPLAIN,
          ].join('\n'),
        };
      }),
  };

  const s105 = {
    id: 'S1-05',
    evaluate: (event, ctx) =>
      each(event, ctx, async (op) => {
        if (ctx.hasLoaded('grill-with-docs')) return { violation: false, reason: 'loaded' };
        if (ctx.loadUnreadable()) return { violation: false, reason: 'load-log-unreadable' };
        if (op.issue == null) return { violation: false, reason: 'issue-unknown' };
        const ticket = await lookupIssue(op.issue);
        if (!ticket) throw new GithubUnavailable(`查不到票 #${op.issue}`);
        const map = [ticket, ticket.parent].find((t) => t && isMapIssue(t));
        if (!map) return { violation: false, reason: 'not-product-map' };
        if (nonProductNumbers(ctx.map).includes(map.number)) return { violation: false, reason: 'non-product-map' };
        return {
          violation: true,
          reason: 'no-grill-with-docs',
          message: [
            `定案留言被擋下（S1-05）：票 #${op.issue} 屬於產品地圖 #${map.number}，這個對話沒有載入 grill-with-docs。只載入 grilling 不算。`,
            '缺少：載入過 grill-with-docs。',
            '補法：用 Skill 工具載入 grill-with-docs，照它的流程逐題追問並同步術語表與決策紀錄，再送出定案留言。',
            '地圖不屬於產品時，由使用者把它加進對照表的 nonProductMaps。',
            EXPLAIN,
          ].join('\n'),
        };
      }),
  };

  return { s103, s104, s105 };
}

/**
 * 對一次工具呼叫執行三道檢查。不是定案留言時回傳空陣列，不留紀錄。
 * 回傳 [{ check, action, reason, status, message? }]。
 */
export async function runFinalCommentChecks(event, map, { env = process.env, lookupIssue } = {}) {
  if (finalCommentOps(event).length === 0) return [];
  const { s103, s104, s105 } = createFinalCommentChecks(lookupIssue ? { lookupIssue } : {});
  const results = [];
  for (const check of [s103, s104, s105]) results.push({ check: check.id, ...(await runCheck(check, event, map, { env })) });
  return results;
}
