// PermissionRequest hook：雲端工作階段沒有人在旁邊，凡是要停下來等人按允許的動作，直接拒絕並說明怎麼改，
// 讓工作的模型自己換寫法。只會拒絕，從不放行，所以不會讓原本要問人的動作變成自動執行。
// 本機的對話不受影響（有人在看）。問使用者問題、交計畫這兩種本來就是要給人看的，不攔。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const FOR_PEOPLE = new Set(['AskUserQuestion', 'ExitPlanMode']);

const MESSAGE = [
  '這個動作要人按允許，但雲端沒有人在看，所以自動拒絕。使用者沒有拒絕你的工作，請改用不需要允許的做法繼續：',
  '- 刪檔：寫完整的實際路徑，不要用變數組路徑（例如 rm $S/$x）。自己的暫存資料夾不必清，雲端用完就丟。',
  '- 連不到的 repo、環境或外部來源：不要再試，在回報寫明沒有查到什麼。',
  '- 其他：換一個安全的寫法；真的只有人能做的，跳過它、做完其餘的，最後在回報寫明。',
  '不要用別的方式繞過去做同一件危險的事，也不要重送一樣的呼叫。',
].join('\n');

/** 要拒絕時回傳 hook 的輸出，不管時回傳 null。 */
export function decide(input, env = process.env) {
  if (env.CLAUDE_CODE_REMOTE !== 'true') return null;
  if (FOR_PEOPLE.has(input?.tool_name)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'deny', message: MESSAGE, interrupt: false },
    },
  };
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  let input = null;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    // 讀不懂輸入時照樣判斷：雲端拒絕，本機不管
  }
  const out = decide(input);
  if (out) process.stdout.write(JSON.stringify(out));
}
