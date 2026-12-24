// 主控結束回合（Stop）的檢查入口（#668，規格 #658「每道檢查共用的規則」）。
// 每道結束回合的檢查接在這裡：把自己的 { id, evaluate } 加進 stop-checks.mjs 的清單。
// 擋下的次數與 [skip-flow] 由這支共用，檢查自己不處理。
//
// 流程：
// 1. 只處理主控自己的結束回合（沒有 agent_id 的 Stop）。子代理的回報走完成檢查表，不經過這裡。
// 2. 每道檢查交給 runCheck。狀態、出錯放行、逾時與判斷紀錄都由 runCheck 處理。
// 3. 有檢查要擋下時：
//    a. 同一個回合已擋下 MAX_STOP_BLOCKS 次，放行並留一筆紀錄，原因代號 stop-limit-release。
//    b. 使用者親自寫了 [skip-flow]，消耗那一次授權並放行，留一筆紀錄，原因代號 skip-flow-release。
//    c. 否則擋下，並記一筆活動 stop-block，下次算次數用。
// 「回合」從使用者最後一次親自送出的提示（活動 user-reply）算起。擋下的次數由所有結束回合的檢查合計。
import { auditReportActivity } from './decision-audit-checks.mjs';
import { readSessionRecords } from './artifact-gate-lib.mjs';
import { questionParagraphs } from './basis-checks.mjs';
import { checkType, runCheck } from './check-lib.mjs';
import { githubBudgetMs, withGithubBudget } from './gh-lib.mjs';
import { appendRecord, baseRecord, capMessage, decisionLogPath, defaultLogDir, loadLogPath } from './lib.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';

export const MAX_STOP_BLOCKS = 2;
export const STOP_GATE = 'stop-gate';

/** 主控自己的結束回合：Stop 事件，沒有 agent_id。 */
export const isMainStop = (event) => event?.hook_event_name === 'Stop' && !event.agent_id;

/** 這個回合已經擋下幾次。records 是 readSessionRecords 的結果，依寫入順序。使用者回覆之後從頭算。 */
export function blocksThisTurn(records) {
  let n = 0;
  for (const r of records) {
    if (r?.type !== 'activity') continue;
    if (r.kind === 'user-reply') n = 0;
    else if (r.kind === 'stop-block') n += 1;
  }
  return n;
}

function writeRelease(env, check, event, status, reason) {
  try {
    appendRecord(decisionLogPath(defaultLogDir(env), event.session_id), {
      ...baseRecord(checkType(check.id), event),
      check: check.id,
      status,
      reason,
      action: 'note',
    });
  } catch {
    // 無處可記，放行
  }
}

/** 主控的回覆有提問段落時，記一筆活動 question-asked（S1-07，#675）。只記種類與時間，不記提問的內容。 */
export function recordQuestionAsked(logDir, event) {
  try {
    if (!isMainStop(event) || event.turn_end === false || questionParagraphs(event.last_assistant_message ?? '').length === 0) return;
    appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), kind: 'question-asked' });
  } catch {
    // 紀錄寫不進去也不能卡住工作
  }
}

/**
 * 跑主控結束回合的全部檢查。回傳 { block: boolean, message? }。
 * checks 是 [{ id, evaluate }]。不是主控的結束回合時直接回傳 { block: false }，不留紀錄。
 */
export async function runStopChecks(event, map, checks, { env = process.env, timeoutMs } = {}) {
  if (!isMainStop(event)) return { block: false };
  try {
    // 整次結束回合查 GitHub 的時間總額（#1346）：每道檢查共用同一份，用完的檢查立即放行
    return await withGithubBudget(githubBudgetMs(event), () => runMainStopChecks(event, map, checks, { env, timeoutMs }));
  } finally {
    recordQuestionAsked(defaultLogDir(env), event);
  }
}

async function runMainStopChecks(event, map, checks, { env, timeoutMs }) {
  const blocked = [];
  for (const check of checks) {
    const r = await runCheck(check, event, map, { env, ...(timeoutMs ? { timeoutMs } : {}) });
    if (r.action === 'block') blocked.push({ check, r });
  }
  if (blocked.length === 0) return { block: false };

  const logDir = defaultLogDir(env);
  let count = 0;
  try {
    count = blocksThisTurn(readSessionRecords(logDir, event).records);
  } catch {
    // 讀不到次數時，當成第一次
  }
  const first = blocked[0];
  if (count >= MAX_STOP_BLOCKS) {
    for (const b of blocked) writeRelease(env, b.check, event, b.r.status, 'stop-limit-release');
    return { block: false };
  }
  const ids = blocked.map((b) => b.check.id);
  if (consumeSkipFlow(logDir, event, STOP_GATE, { reason: first.r.reason, check: first.check.id })) {
    for (const b of blocked) writeRelease(env, b.check, event, b.r.status, 'skip-flow-release');
    return { block: false };
  }
  try {
    appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), kind: 'stop-block', checks: ids });
  } catch {
    // 寫不進去時照樣擋下，只是算不到次數
  }
  const footer = `結束回合被擋下，這個回合第 ${count + 1} 次，上限 ${MAX_STOP_BLOCKS} 次。補完後再結束回合。`;
  return { block: true, message: capMessage([...blocked.map((b) => b.r.message), footer]) };
}

/** 決定查核的子代理回報時，在主控的活動紀錄記一筆 audit-report，只記報告的摘要值（#685，S2-07）。 */
export function recordAuditReport(logDir, event) {
  try {
    const activity = auditReportActivity(event);
    if (activity) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', { ...event, agent_id: null, agent_type: null }), ...activity });
  } catch {
    // 紀錄寫不進去也不能卡住工作
  }
}

/** 工人回報完成時，在主控的活動紀錄記一筆 worker-done。紀錄屬於主控（agent_id 是 null），專案進度那一列用它判斷。 */
export function recordWorkerDone(logDir, event) {
  try {
    appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', { ...event, agent_id: null, agent_type: null }), kind: 'worker-done' });
  } catch {
    // 紀錄寫不進去也不能卡住工作
  }
}
