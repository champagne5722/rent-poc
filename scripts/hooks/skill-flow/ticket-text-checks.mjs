// R-05（#674，規格 #658）：主控問使用者的每一題，票上必須有全文。
// 提問有兩種。
// 一是回覆裡以「Q」加數字開頭的段落（判斷與 R-02 共用，見 basis-checks.mjs）。
// 二是提問工具（AskUserQuestion）的題目與選項。
// 結束回合：回覆裡每個提問段落的全文，必須出現在這個對話送出過留言的某一張票的某一則留言。
// 提問工具：題目與每個選項的文字，必須在呼叫之前出現在同樣的留言。
// 「這個對話送出過留言的票」來自活動紀錄 comment-issue（activity.mjs）。對話還沒送出過任何票的留言時，不受約束。
// 比對時忽略空白、標點與全形半形的差異。不依賴 Claude Code。GitHub 查詢可注入，測試不連線。
import { ghFetchComments } from './atlas-checks.mjs';
import { questionParagraphs } from './basis-checks.mjs';

export const CHECK_ID = 'R-05';

/** 比對用的正規化：全形轉半形（NFKC）、去掉空白與標點符號。 */
export const normalize = (s) => String(s).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

const preview = (s) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > 40 ? `${t.slice(0, 40)}…` : t;
};

/** 提問工具的全部文字：題目、每個選項的標籤與說明。 */
export function askTexts(toolInput) {
  const out = [];
  for (const q of Array.isArray(toolInput?.questions) ? toolInput.questions : []) {
    if (typeof q?.question === 'string') out.push(q.question);
    for (const o of Array.isArray(q?.options) ? q.options : []) {
      if (typeof o === 'string') out.push(o);
      else {
        if (typeof o?.label === 'string') out.push(o.label);
        if (typeof o?.description === 'string') out.push(o.description);
      }
    }
  }
  return out.filter((t) => normalize(t) !== '');
}

/** deps.fetchComments(number, { cwd })：回傳留言陣列，查不到丟 GithubUnavailable。 */
export function createQuestionChecks({ fetchComments = ghFetchComments } = {}) {
  // 同一組檢查內，同一張票只查一次
  const memo = new Map();
  const comments = async (n, cwd) => {
    if (!memo.has(n)) memo.set(n, await fetchComments(n, { cwd }));
    return memo.get(n);
  };

  const r05 = {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      const isStop = event?.hook_event_name === 'Stop';
      const isAsk = event?.hook_event_name === 'PreToolUse' && event.tool_name === 'AskUserQuestion';
      if (isStop ? event.agent_id || event.turn_end === false : !isAsk || event.agent_id) return { violation: false, reason: 'not-applicable' };
      const texts = isStop ? questionParagraphs(event.last_assistant_message ?? '') : askTexts(event.tool_input);
      if (texts.length === 0) return { violation: false, reason: isStop ? 'no-question' : 'no-ask-text' };
      const issues = [...new Set(ctx.records().filter((r) => r?.type === 'activity' && r.kind === 'comment-issue' && Number.isInteger(r.issue)).map((r) => r.issue))];
      if (issues.length === 0) return { violation: false, reason: 'no-ticket' };
      const cwd = event.cwd || process.cwd();
      const bodies = [];
      for (const n of issues) for (const c of await comments(n, cwd)) if (typeof c?.body === 'string') bodies.push(normalize(c.body));
      // 提問段落必須整段在同一則留言。提問工具的題目與選項可以分在不同則留言。
      const present = (t) => bodies.some((b) => b.includes(normalize(t)));
      const missing = texts.filter((t) => !present(t));
      if (missing.length === 0) return { violation: false, reason: isStop ? 'questions-in-ticket' : 'ask-in-ticket' };
      const where = issues.map((n) => `#${n}`).join('、');
      const list = missing.map((t) => `「${preview(t)}」`).join('、');
      if (isStop) {
        return {
          violation: true,
          reason: 'question-not-in-ticket',
          message: [
            `結束回合被擋下（R-05）：回覆裡有 ${missing.length} 個提問段落，全文沒有出現在這個對話送出過留言的票（${where}）。缺：${list}。`,
            `補法：用 gh issue comment 把這段提問的全文（含理由與選項）寫到 ${where} 其中一張票的同一則留言，再結束回合。只改寫大意不算，文字必須一致，空白與全形半形標點的差異不計。`,
          ].join('\n'),
        };
      }
      return {
        violation: true,
        reason: 'ask-text-not-in-ticket',
        message: [
          `提問被擋下（R-05）：提問工具的題目與選項，有 ${missing.length} 段沒有先寫到這個對話送出過留言的票（${where}）。缺：${list}。整個提問工具的呼叫沒有執行。`,
          `補法：先用 gh issue comment 把題目與每個選項（含說明）的全文寫到 ${where} 其中一張票，再重新呼叫提問工具，文字必須一致，空白與全形半形標點的差異不計。`,
        ].join('\n'),
      };
    },
  };
  return { r05 };
}
