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
  decisionLogPath,
  defaultLogDir,
  loadMapChecked,
  logError,
  readStdinJson,
} from './lib.mjs';
import { evaluateDispatchRoles } from './dispatch-roles.mjs';
import { recordAssignment, skillLineSummary } from './dispatch-rules.mjs';
import { fetchTicketWithGh } from './precondition-lib.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';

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
    const logDir = defaultLogDir(env);
    const result = evaluateDispatchRoles(event, map, {
      home: env.SKILL_FLOW_HOME || undefined,
      logDir,
      fetchTicket: (repo, n) => fetchTicketWithGh(repo, n, env),
    });
    // 判斷紀錄多存 skill 行的摘要（#389）。不存指令的其他內容。
    const lineInfo = skillLineSummary(event.tool_input?.prompt);
    if (result.action !== 'allow') {
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('dispatch', event),
        skill: result.skill,
        reason: result.reason,
        action: result.action,
        source: result.source,
        ...lineInfo,
      });
    } else if (result.parsed && !result.parsed.none && result.parsed.skills.length > 0) {
      // 照規則寫了 skill 的放行也留一筆，統計才算得出放行次數
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('dispatch', event),
        skill: result.parsed.skills[0],
        reason: 'skill-ok',
        action: 'allow',
        source: result.source,
        ...lineInfo,
      });
    }
    // 前置檢查放行或查不到時，也留一筆判斷紀錄（#574）
    if (result.precondition) {
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('dispatch', event),
        skill: result.precondition.skill,
        reason: result.precondition.reason,
        action: result.precondition.action,
        source: result.source,
        ...lineInfo,
      });
    }
    if (result.action !== 'block' && result.parsed && (result.parsed.none || result.parsed.skills.length > 0)) {
      // none 加理由的放行，也在決策紀錄留一筆
      if (result.parsed.none && result.action === 'allow') {
        appendRecord(decisionLogPath(logDir, event.session_id), { ...baseRecord('dispatch', event), skill: 'none', reason: 'none-with-reason', action: 'allow', source: result.source, ...lineInfo, none_reason: result.parsed.noneReason });
      }
      recordAssignment(logDir, event, result.parsed, { level: result.action });
    }
    // 使用者寫了 [skip-flow]：放行這一次被擋下的派工（#312）
    const skipped = result.action !== 'allow' && consumeSkipFlow(logDir, event, 'dispatch-gate', { skill: result.skill ?? null, reason: result.reason });
    if (result.action === 'block' && !skipped) {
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
