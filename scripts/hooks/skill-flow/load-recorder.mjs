// PostToolUse hook。matcher 有兩筆：Read|Skill，以及 AskUserQuestion|Edit|Write|MultiEdit（#665）。
// 工人讀取對照表內的 SKILL.md，或用 Skill 工具載入時，寫進載入紀錄（#302）。
// 使用者回答提問，或改術語表與決策紀錄時，寫活動紀錄（#665）。
// 紀錄由程式寫入，放在 .claude/skill-flow-loads/<session_id>.jsonl。紀錄檔不納入版本控制。
// 永遠結束碼 0。出錯、對照表讀不到時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractActivity, extractProofActivities } from './activity.mjs';
import { digestPayload, recordWrite, sheetPayloadOf } from './progress-sheet.mjs';
import { extractMattRead, mattSkillFiles, recordMattRead, wrapperNames } from './matt-files.mjs';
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
    const home = env.SKILL_FLOW_HOME || undefined;
    // 活動紀錄（#665）：使用者回答提問、改術語表與決策紀錄
    const activity = extractActivity(event, map);
    if (activity) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), ...activity });
    // 證明登記表的活動（#668，S1-06）：開票、關票、定案留言、合併 PR、更新進度的工具
    for (const a of extractProofActivities(event, map)) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), ...a });
    // 寫進度表的 update（#677，S2-01）：另記在所有對話共用的寫入紀錄，檢查用它比對摘要值
    const written = sheetPayloadOf(event);
    if (written) recordWrite(logDir, digestPayload(written), event);
    const load = extractLoad(event, map, { home });
    if (load) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('load', event), ...load });
    // R-01（#670）：讀 Matt 的任何 .md 檔，或載入外掛的 skill，都記一筆，含這次是不是全文。
    const matt = extractMattRead(event, { wrapperNames: wrapperNames(map), files: event.tool_name === 'Skill' ? mattSkillFiles(home) : new Map() });
    if (matt) recordMattRead(logDir, event, matt);
  } catch (e) {
    logError(env, 'load-recorder', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
