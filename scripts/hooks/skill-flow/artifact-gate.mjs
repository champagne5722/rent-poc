// PreToolUse hook（matcher: Bash|Edit|Write|MultiEdit|NotebookEdit）：產出物閘門（#303）。
// 一、建 issue 前，發出者必須載入過 to-tickets。二、沒有工作對話標記的對話（主控）不得改程式碼。
// 對照表 enforce 不是 true 時只記錄（<session>.decisions.jsonl），不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到或格式錯誤時一律放行，並在 errors.jsonl 留一筆紀錄與 stderr 警告。
// 逾時由 Claude Code 的 timeout 終止行程，視為放行，此時無法留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DOCUMENT_PATTERNS, decideArtifacts, isCodeFile, readLoads, roleOf } from './artifact-gate-lib.mjs';
import { createBasisLineCheck, mayCreateIssue } from './basis-line-checks.mjs';
import { runCheck } from './check-lib.mjs';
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
    const loads = readLoads(logDir, event);
    const results = decideArtifacts(event, map, {
      role,
      home: env.SKILL_FLOW_HOME || undefined,
      hasLoaded: (skill) => loads.records.some((r) => r.skill === skill),
      loadUnreadable: () => loads.unreadable,
      isCodeFile: (file) => isCodeFile(file, { patterns, cwd: event.cwd || process.cwd() }),
    });
    // S2-05（#681）：to-spec、to-tickets 建的 issue，本文必須有「依據的決定：」那一行。
    // 先於下面的紀錄執行，讓既有的「最後一筆是 artifact 紀錄」的讀法不變。
    // 前提用 S2-05 自己的辨識（#1413：函式、迴圈裡的開票也認得）。找開票的程式出錯時照樣交給 runCheck，不讓例外跳過後面的檢查。
    if (mayCreateIssue(event)) {
      const r = await runCheck(createBasisLineCheck(), event, map, { env });
      if (r.action === 'block' && !consumeSkipFlow(logDir, event, HOOK, { reason: r.reason, check: 'S2-05' })) {
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
    }
    // 每個受檢查的操作各留一筆紀錄，放行的建 issue 也留（#372）
    let blockedResult = null;
    results.forEach((result, index) => {
      if (result.action === 'allow' && !result.op) return;
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('artifact', event),
        role,
        skill: result.skill ?? null,
        reason: result.reason,
        action: result.action,
        op_index: index,
        op_count: results.length,
      });
      if (result.action === 'block' && !blockedResult) blockedResult = result;
    });
    // 使用者寫了 [skip-flow]：放行這一次操作（#312）
    const flagged = blockedResult ?? results.find((r) => r.action === 'warn');
    const skipped = flagged && consumeSkipFlow(logDir, event, HOOK, { skill: flagged.skill ?? null, reason: flagged.reason });
    if (blockedResult && !skipped) {
      process.stderr.write(`${blockedResult.message}\n`);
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
