// 活動紀錄（#665，規格 #658 S1-03、S1-04）。
// 「定案」的檢查要查這個對話做過什麼：使用者有沒有回覆、有沒有改術語表或決策紀錄。
// 紀錄與載入紀錄放同一份檔案（<session_id>.jsonl），type 是 activity，kind 是下列三種之一。
// 紀錄只有種類，不含提示、回答與檔案內容。先後以檔案裡的順序為準，不比時間。
//   user-reply：使用者親自送出的提示（不含子代理的回報、轉送的訊息）。寫入處是 skip-flow.mjs。
//   user-answer：使用者對提問工具（AskUserQuestion）的回答。寫入處是 load-recorder.mjs。
//   doc-edit：用 Edit、Write、MultiEdit 改了術語表或決策紀錄。寫入處是 load-recorder.mjs。
import { isOwnedFile } from './checkpoint-lib.mjs';

export const REPLY_KINDS = ['user-reply', 'user-answer'];
/** 術語表與決策紀錄的負責 skill，檔案樣式取自對照表的 protectedFiles。 */
const DOC_OWNER = 'domain-modeling';

/**
 * 從 PostToolUse 事件取出活動。回傳 { kind } 或 null。
 * 限制：只認 Edit、Write、MultiEdit。用 Bash 的 sed 或重導向改檔不算。
 */
export function extractActivity(event, map, cwd = event?.cwd || process.cwd()) {
  const tool = event?.tool_name;
  // 提問工具要在使用者回答之後（PostToolUse）才算，主控送出題目那一刻不算
  if (tool === 'AskUserQuestion') return event?.hook_event_name === 'PostToolUse' ? { kind: 'user-answer' } : null;
  if (['Edit', 'Write', 'MultiEdit'].includes(tool)) {
    const file = event?.tool_input?.file_path;
    if (typeof file === 'string' && isOwnedFile(file, map, DOC_OWNER, cwd)) return { kind: 'doc-edit' };
  }
  return null;
}
