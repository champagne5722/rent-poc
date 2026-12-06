// PostToolUse hook（matcher: Read|Skill）：工人讀取對照表內的 SKILL.md，或用 Skill 工具載入時，寫進載入紀錄（#302）。
// 紀錄由程式寫入，放在 .claude/skill-flow-loads/<session_id>.jsonl，不納入版本控制。
// 永遠結束碼 0。出錯、對照表讀不到時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    const home = env.SKILL_FLOW_HOME || undefined;
    const load = extractLoad(event, map, { home });
    if (load) appendRecord(loadLogPath(defaultLogDir(env), event.session_id), { ...baseRecord('load', event), ...load });
    // R-01（#670）：讀 Matt 的任何 .md 檔，或載入外掛的 skill，都記一筆，含這次是不是全文。
    const matt = extractMattRead(event, { wrapperNames: wrapperNames(map), files: event.tool_name === 'Skill' ? mattSkillFiles(home) : new Map() });
    if (matt) recordMattRead(defaultLogDir(env), event, matt);
  } catch (e) {
    logError(env, 'load-recorder', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
