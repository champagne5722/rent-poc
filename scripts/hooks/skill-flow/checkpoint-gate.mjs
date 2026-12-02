// PreToolUse hook（matcher: Bash|Edit|Write|MultiEdit|NotebookEdit）：檢查點閘門（#315）。
// 檢查四件事：結論留言的階段標記、關票、開 PR、圖的來源檔與匯出檔。設定在對照表的 `checkpoints`。
// 對照表 enforce 不是 true 時只記錄（<session>.decisions.jsonl），不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到或格式錯誤時一律放行，並在 errors.jsonl 留一筆紀錄與 stderr 警告。
// 紀錄不含指令全文與留言內容。逾時由 Claude Code 的 timeout 終止行程，視為放行，此時無法留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasLoadedBy } from './artifact-gate-lib.mjs';
import { decideCheckpoint } from './checkpoint-lib.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';
import { appendRecord, baseRecord, decisionLogPath, defaultLogDir, loadMapChecked, logError, readStdinJson } from './lib.mjs';

const HOOK = 'checkpoint-gate';

function warn(message) {
  try {
    process.stderr.write(`skill-flow 警告：${HOOK} 出錯，已放行。${message}\n`);
  } catch {
    // 無處可寫，放行
  }
}

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, HOOK, null, input.error);
      warn(input.error);
      return 0;
    }
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, HOOK, event, error);
      warn(error);
      return 0;
    }
    const logDir = defaultLogDir(env);
    const result = decideCheckpoint(event, map, { hasLoaded: (skill) => hasLoadedBy(logDir, event, skill) });
    if (result.action === 'allow') return 0;
    appendRecord(decisionLogPath(logDir, event.session_id), {
      ...baseRecord('checkpoint', event),
      checkpoint: result.checkpoint ?? null,
      stage: result.stage ?? null,
      skill: result.skill ?? null,
      reason: result.reason,
      action: result.action,
    });
    // 使用者寫了 [skip-flow]：放行這一次操作（#312）。note 不是違規，不消耗
    const skipped = result.action !== 'note' && consumeSkipFlow(logDir, event, HOOK, { skill: result.skill ?? null, reason: result.reason });
    if (result.action === 'block' && !skipped) {
      process.stderr.write(`${result.message}\n`);
      return 2;
    }
    return 0;
  } catch (e) {
    logError(env, HOOK, event, e);
    warn(String(e?.message ?? e));
    return 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
