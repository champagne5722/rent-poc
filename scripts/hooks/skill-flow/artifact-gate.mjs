// PreToolUse hook（matcher: Bash|Edit|Write|MultiEdit|NotebookEdit）：產出物閘門（#303）。
// 一、建 issue 前，發出者必須載入過 to-tickets。二、沒有工作對話標記的對話（主控）不得改程式碼。
// 對照表 enforce 不是 true 時只記錄（<session>.decisions.jsonl），不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到或格式錯誤時一律放行，並在 errors.jsonl 留一筆紀錄與 stderr 警告。
// 逾時由 Claude Code 的 timeout 終止行程，視為放行，此時無法留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DOCUMENT_PATTERNS, decideArtifact, hasLoadedBy, isCodeFile, roleOf } from './artifact-gate-lib.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';
import { appendRecord, baseRecord, decisionLogPath, defaultLogDir, loadMapChecked, logError, readStdinJson } from './lib.mjs';

const HOOK = 'artifact-gate';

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
    let role = 'controller';
    try {
      role = roleOf(logDir, event);
    } catch (e) {
      logError(env, HOOK, event, e);
      // 讀不到標記：視為無標記（主控）
    }
    const patterns = Array.isArray(map.documentPatterns) ? map.documentPatterns : DEFAULT_DOCUMENT_PATTERNS;
    const result = decideArtifact(event, map, {
      role,
      home: env.SKILL_FLOW_HOME || undefined,
      hasLoaded: (skill) => hasLoadedBy(logDir, event, skill),
      isCodeFile: (file) => isCodeFile(file, { patterns, cwd: event.cwd || process.cwd() }),
    });
    if (result.action === 'allow') return 0;
    appendRecord(decisionLogPath(logDir, event.session_id), {
      ...baseRecord('artifact', event),
      role,
      skill: result.skill ?? null,
      reason: result.reason,
      action: result.action,
    });
    // 使用者寫了 [skip-flow]：放行這一次操作（#312）
    const skipped = consumeSkipFlow(logDir, event, HOOK, { skill: result.skill ?? null, reason: result.reason });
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
