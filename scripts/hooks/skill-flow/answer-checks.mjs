// S1-07（#675，規格 #658）：使用者回答提問之後，答案必須寫到票上。
// 提問的定義同 R-05：回覆裡以 Q 加數字開頭的段落，或提問工具（AskUserQuestion）。
// 「使用者回答」有兩種，都從活動紀錄判斷，紀錄有時間（ts）：
//   user-answer：使用者回答了提問工具。
//   user-reply 緊接在 question-asked 之後：使用者回覆了含提問段落的回覆。question-asked 由 stop-lib.mjs 在主控結束回合時記。
// 結束回合時，最近一次回答之後，這個對話必須送出過票的留言（活動 comment-issue）。程式只查有沒有留言，不查留言寫得對不對。
// 這個對話還沒送出過任何票的留言時，不受約束（同 R-05）。不連 GitHub，不依賴 Claude Code。
import { capMessage } from './lib.mjs';

export const CHECK_ID = 'S1-07';

/**
 * 提問之後使用者的提示是不是回答（用詞判斷，會有漏擋與誤擋）。兩組詞在 skill-map.json 的 answerWords：
 * 1. 斜線指令開頭的不算。
 * 2. 含 notAnswer 任一詞的不算。詞裡有「+」表示每一段都要出現（「給我+圖」）。
 * 3. 剩下的，含 Q 加數字的引用，或含 answer 任一詞，才算。
 */
export function isAnswerPrompt(prompt, map) {
  if (typeof prompt !== 'string') return false;
  const text = prompt.trim();
  if (/^(<command-name>\s*)?\//.test(text)) return false;
  const words = map?.answerWords ?? {};
  const has = (w) => String(w).split('+').every((part) => text.includes(part));
  if ((words.notAnswer ?? []).some(has)) return false;
  return /Q\d/i.test(text) || (words.answer ?? []).some(has);
}

/**
 * 掃描活動紀錄（依寫入順序），回傳 { answered, everAnswered, tickets }。
 * answered：最近一次回答之後還沒有票的留言。tickets：這個對話送出過留言的票號。
 */
export function scanAnswers(records) {
  let asked = false;
  let answered = false;
  let everAnswered = false;
  const tickets = new Set();
  for (const r of records) {
    if (r?.type !== 'activity') continue;
    if (r.kind === 'question-asked') asked = true;
    else if (r.kind === 'user-answer' || (r.kind === 'user-reply' && asked && r.answerLike === true)) {
      answered = true;
      everAnswered = true;
      if (r.kind === 'user-reply') asked = false;
    } else if (r.kind === 'user-reply') asked = false;
    else if (r.kind === 'comment-issue') {
      answered = false;
      if (Number.isInteger(r.issue)) tickets.add(r.issue);
    }
  }
  return { answered, everAnswered, tickets: [...tickets] };
}

export function createAnswerCheck() {
  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      const { answered, everAnswered, tickets } = scanAnswers(ctx.records());
      if (tickets.length === 0) return { violation: false, reason: 'no-ticket' };
      if (!everAnswered) return { violation: false, reason: 'no-answer' };
      if (!answered) return { violation: false, reason: 'answer-in-ticket' };
      const where = tickets.map((n) => `#${n}`).join('、');
      return {
        violation: true,
        reason: 'answer-not-in-ticket',
        message: capMessage([
          '結束回合被擋下（S1-07）：使用者回答了提問，回答之後這個對話沒有送出過票的留言。',
          `補法：用 gh issue comment 把使用者的答案（含原話與你的處理）寫到 ${where} 其中一張票，再結束回合。程式只查有沒有送出留言，不查內容。`,
        ]),
      };
    },
  };
}
