// PreToolUse hook（不設 matcher，涵蓋全部工具）：S1-01（#664，規格 #658）。
// 每次工具呼叫都留一筆紀錄，出錯時查得到主控走了哪一條路。紀錄只含工具名稱與發出者（agent_id、agent_type）。
// 預設的動作是放行。這一條沒有擋下的條件，所以沒有試跑與「擋下」的步驟。
// 「輸出工具」表在對照表的 outputTools：哪些工具把東西交給使用者，各自套用哪一條規則。表上沒有的工具只記錄。
// 目前只有 record 一條規則（放行並記錄）。之後某一種工具出錯時，照 README 的步驟在表上加規則。
// 永遠結束碼 0。出錯時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheck } from './check-lib.mjs';
import { loadMap, logError, readStdinJson } from './lib.mjs';

export const CHECK_ID = 'S1-01';

/** 在「輸出工具」表找工具。回傳表上的一列，沒有時回傳 null。 */
export function findOutputTool(map, toolName) {
  if (typeof toolName !== 'string') return null;
  for (const row of map?.outputTools?.tools ?? []) {
    try {
      if (new RegExp(row.match).test(toolName)) return row;
    } catch {
      // 壞掉的樣式略過
    }
  }
  return null;
}

/** 判斷函式：永遠不違規。原因代號寫出走了哪一條路。 */
export function evaluate(event, ctx) {
  const row = findOutputTool(ctx.map, event?.tool_name);
  return { violation: false, reason: row ? `output-tool-${String(row.rule).replace(/[^a-z0-9-]/g, '') || 'unknown'}` : 'not-in-table' };
}

export const check = { id: CHECK_ID, evaluate, recordTool: true };

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'tool-gate', null, input.error);
      return 0;
    }
    await runCheck(check, event, loadMap(), { env });
  } catch (e) {
    logError(env, 'tool-gate', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
