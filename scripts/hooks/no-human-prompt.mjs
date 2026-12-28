// PermissionRequest hook：雲端工作階段沒有人在旁邊，凡是要停下來等人按允許的動作，直接拒絕並說明怎麼改，
// 讓工作的模型自己換寫法。只會拒絕，從不放行，所以不會讓原本要問人的動作變成自動執行。
// 本機的對話不受影響（有人在看）。問使用者問題、交計畫這兩種本來就是要給人看的，不攔。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const FOR_PEOPLE = new Set(['AskUserQuestion', 'ExitPlanMode']);

const MESSAGE = [
  '這個動作要人按允許，但雲端沒有人在看，所以自動拒絕。這不代表使用者同意或不同意這件事，也不是要你換個寫法避開詢問。請這樣繼續：',
  '- 刪除：暫存檔不必清，雲端用完就丟，跳過就好。工作真的需要刪，只能刪你在這次工作自己建立的檔，逐一寫出完整路徑，讓系統看得出要刪什麼、重新判斷。不是你建的、或不確定是誰建的，不要刪。',
  '- 連不到的 repo、環境或外部來源：不要再試，在回報寫明沒有查到什麼。',
  '- 其他：這件事需要使用者授權，不要用別的方式做到同樣的結果。跳過它、做完其餘的，在回報寫明想做什麼、為什麼需要，由使用者決定。',
  '不要重送一樣的呼叫。',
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
