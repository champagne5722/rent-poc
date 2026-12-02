// PreToolUse hook（matcher: Agent|Task）：派工指令沒寫對照表內的 skill 名稱與 SKILL.md 位置時擋下（#302）。
// 對照表 enforce 不是 true 時只記錄（<session>.decisions.jsonl），不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到或格式錯誤時一律放行，並在 errors.jsonl 留一筆紀錄。
// 逾時由 Claude Code 的 timeout 終止行程，視為放行，此時無法留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendRecord,
  baseRecord,
  decideDispatch,
  decisionLogPath,
  defaultLogDir,
  loadMapChecked,
  logError,
  readStdinJson,
} from './lib.mjs';

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'dispatch-gate', null, input.error);
      return 0;
    }
    if (event.tool_name !== 'Agent' && event.tool_name !== 'Task') return 0;
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'dispatch-gate', event, error);
      return 0;
    }
    const result = decideDispatch(event, map, { home: env.SKILL_FLOW_HOME || undefined });
    if (result.action === 'allow') return 0;
    appendRecord(decisionLogPath(defaultLogDir(env), event.session_id), {
      ...baseRecord('dispatch', event),
      skill: result.skill,
      reason: result.reason,
      action: result.action,
    });
    if (result.action === 'block') {
      process.stderr.write(`${result.message}\n`);
      return 2;
    }
    return 0;
  } catch (e) {
    logError(env, 'dispatch-gate', event, e);
    return 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
