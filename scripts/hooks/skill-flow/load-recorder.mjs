// PostToolUse hook（matcher: Read|Skill，另一筆 AskUserQuestion|Edit|Write|MultiEdit，#665）：工人讀取對照表內的 SKILL.md，或用 Skill 工具載入時，寫進載入紀錄（#302）。使用者回答提問與改術語表、決策紀錄時，寫活動紀錄（#665）。
// 紀錄由程式寫入，放在 .claude/skill-flow-loads/<session_id>.jsonl，不納入版本控制。
// 永遠結束碼 0。出錯、對照表讀不到時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractActivity } from './activity.mjs';
import { appendRecord, baseRecord, defaultLogDir, extractLoad, loadLogPath, loadMapChecked, logError, readStdinJson } from './lib.mjs';

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'load-recorder', null, input.error);
      return 0;
    }
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'load-recorder', event, error);
      return 0;
    }
    const logDir = defaultLogDir(env);
    // 活動紀錄（#665）：使用者回答提問、改術語表與決策紀錄
    const activity = extractActivity(event, map);
    if (activity) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), ...activity });
    const load = extractLoad(event, map, { home: env.SKILL_FLOW_HOME || undefined });
    if (!load) return 0;
    appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('load', event), ...load });
  } catch (e) {
    logError(env, 'load-recorder', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
