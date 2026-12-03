// PostToolUse hook（matcher: Bash）：工人執行 diagram-design 的檢查腳本時，寫進紀錄（#384）。
// 完成檢查用這筆紀錄查「這個工人有沒有執行過自我檢查與幾何檢查」，不採用工人在報告裡的自述。
// 紀錄放在載入紀錄同一份檔案（.claude/skill-flow-loads/<session_id>.jsonl），type 是 tool-run。
// 只認用 python 執行的 self_check.py 與 verify_geometry.py。cat、grep、編輯這兩支腳本都不算。
// #454 起另記測試、型別檢查與 gh pr create 的執行（test-run-lib.mjs）。PostToolUseFailure 也掛這支，用來記失敗的執行。
// 永遠結束碼 0。出錯時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractRuns } from './test-run-lib.mjs';
import { appendRecord, baseRecord, defaultLogDir, loadLogPath, logError, readStdinJson } from './lib.mjs';

export const TOOL_RUN_KINDS = {
  'self-check': 'self_check.py',
  geometry: 'verify_geometry.py',
};

const runRe = (script) => new RegExp(`(?:^|[\\s;&|(])(?:\\S*/)?python[\\d.]*\\s+(?:-\\S+\\s+)*\\S*${script.replace('.', '\\.')}(?=\\s|$|["'])`);

function stdoutOf(event) {
  const r = event?.tool_response;
  if (typeof r === 'string') return r;
  if (r && typeof r.stdout === 'string') return r.stdout;
  return null;
}

/** 檢查腳本的輸出有沒有回報問題。看不出來時回傳 null（當成通過）。 */
function okFromOutput(kind, out) {
  if (out === null) return null;
  if (kind === 'self-check') {
    if (/^FAIL\b/m.test(out)) return false;
    return /^OK\b/m.test(out) ? true : null;
  }
  const m = out.match(/Summary:.*?(\d+)\s+finding/i);
  return m ? Number(m[1]) === 0 : null;
}

/**
 * 從 PostToolUse 事件取出檢查腳本的執行紀錄。不是檢查腳本時回傳 null。
 * 回傳 { kind, target, ok }。target 是指令裡最後一個 .html 路徑，沒有時是 null。ok 是 true、false 或 null（看不出來）。
 */
export function extractToolRun(event) {
  if (event?.tool_name !== 'Bash') return null;
  const command = event?.tool_input?.command;
  if (typeof command !== 'string') return null;
  for (const [kind, script] of Object.entries(TOOL_RUN_KINDS)) {
    if (!runRe(script).test(command)) continue;
    const targets = [...command.matchAll(/[^\s"'`]+\.html\b/g)].map((m) => m[0]);
    return { kind, target: targets.length > 0 ? targets[targets.length - 1] : null, ok: okFromOutput(kind, stdoutOf(event)) };
  }
  return null;
}

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'tool-run-recorder', null, input.error);
      return 0;
    }
    const file = loadLogPath(defaultLogDir(env), event.session_id);
    const run = extractToolRun(event);
    // 指令結束碼不是 0 時，Claude Code 送的是 PostToolUseFailure，沒有輸出可讀。檢查腳本的結果記為有問題（#454）。
    if (run) appendRecord(file, { ...baseRecord('tool-run', event), ...run, ...(event.hook_event_name === 'PostToolUseFailure' ? { ok: false } : {}) });
    // 測試、型別檢查、開 PR 的紀錄（#454）。只記種類、範圍與結果。
    for (const r of extractRuns(event)) appendRecord(file, { ...baseRecord('tool-run', event), ...r });
  } catch (e) {
    logError(env, 'tool-run-recorder', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
