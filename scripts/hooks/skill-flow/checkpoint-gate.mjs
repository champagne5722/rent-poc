// PreToolUse hook（matcher: Bash|Edit|Write|MultiEdit|NotebookEdit）：檢查點閘門（#315）。
// R-06（#676）在操作放行時，於階段的邊界輸出對話長度提示（additionalContext），不擋下。
// 定案留言另查三件事：使用者有回覆、文件有改或寫明不改的理由、產品地圖底下載入 grill-with-docs（#665，final-comment-checks.mjs）。
// S2-04（#680）另擋直接推送到 dev。S2-06（#682）在合併前查決策紀錄的擴散清單。
// 檢查點的設定在對照表的 `checkpoints`：結論留言的階段標記、關票、開 PR、合併 PR 前的 CI（#453）。
// 圖的來源檔與匯出檔由 S1-02 與 S1-08 到 S1-10 另外檢查。
// 對照表 enforce 不是 true 時只記錄（<session>.decisions.jsonl），不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到或格式錯誤時一律放行，並在 errors.jsonl 留一筆紀錄與 stderr 警告。
// 紀錄不含指令全文與留言內容。逾時由 Claude Code 的 timeout 終止行程，視為放行，此時無法留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectIssueCreate, readLoads } from './artifact-gate-lib.mjs';
import { decideCheckpoints, detectCheckpoint } from './checkpoint-lib.mjs';
import r02Check from './basis-checks.mjs';
import spreadCheck from './adr-spread-checks.mjs';
import reviewCheck, { CHECK_ID as REVIEW_CHECK_ID } from './review-checks.mjs';
import { checkMergeForm } from './merge-form.mjs';
import fs from 'node:fs';
import { withGithubBudget } from './gh-lib.mjs';
import { runCheck } from './check-lib.mjs';
import { contextNotice } from './context-notice.mjs';
import { runFinalCommentChecks } from './final-comment-checks.mjs';
import { createAuditCheck } from './decision-audit-checks.mjs';
import { findOperationsOrWhole } from './command-ops.mjs';
import r01Check, { isCommentCommand } from './matt-files.mjs';
import { runMergeChecks } from './merge-check.mjs';
import pushDevCheck, { classifyPush } from './push-dev-checks.mjs';
import shadcnCheck, { mentionsShadcn } from './shadcn-checks.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';
import { appendRecord, baseRecord, decisionLogPath, defaultLogDir, loadMapChecked, logError, readStdinJson } from './lib.mjs';

const HOOK = 'checkpoint-gate';
/** 合併前各項查 GitHub 的檢查共用的時間總額。hook 的逾時是 10 秒，留 1 秒給啟動、寫紀錄與收尾。 */
export const MERGE_BUDGET_MS = 9000;

function warn(message) {
  try {
    process.stderr.write(`skill-flow 警告：${HOOK} 出錯，已放行。${message}\n`);
  } catch {
    // 無處可寫，放行
  }
}

/** 指令是 Bash，而且有一個陳述符合 classify。heredoc 內文與引號內的字不算。 */
const hasOperation = (event, classify) => {
  const command = event.tool_name === 'Bash' ? event.tool_input?.command : null;
  return typeof command === 'string' && findOperationsOrWhole(command, classify, { cwd: event.cwd || process.cwd() }).length > 0;
};

/**
 * 合併指令查 GitHub 之前的環境：gh 找得到、事件的工作目錄存在。
 * 不存在時 spawn 會回 ENOENT，那不是連線失敗，不能放行（#1364 第 3 輪）。
 */
function mergeEnvProblem(event, env) {
  const cwd = event.cwd || process.cwd();
  try {
    if (!fs.statSync(cwd).isDirectory()) throw new Error('not a directory');
  } catch {
    return { reason: 'merge-env-cwd-missing', message: ['合併被擋下（S2-10）：事件的工作目錄不存在，查不了 PR 的審查紀錄。', `目錄：${cwd}`, '補法：在存在的工作目錄執行合併，再重新合併。', '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。'].join('\n') };
  }
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const found = dirs.some((d) => {
    try {
      fs.accessSync(path.join(d, 'gh'), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!found) return { reason: 'merge-env-gh-missing', message: ['合併被擋下（S2-10）：PATH 裡找不到 gh，查不了 PR 的審查紀錄。', '補法：讓 gh 在 PATH 裡（已安裝而且已登入），再重新合併。', '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。'].join('\n') };
  return null;
}

/**
 * CI 檢查用的查詢函式。查 GitHub 的工作目錄一律用事件的 cwd；編號、repo、auto 用 checkMergeForm 的結果（op.target），
 * 不從陳述的文字重切（陳述可能帶著註解裡沒配對的引號，重切會取不到編號，#1364 第 5 輪）。
 */
export function makeMergeChecks(event, env) {
  const command = event?.tool_name === 'Bash' ? event.tool_input?.command : null;
  const form = typeof command === 'string' ? checkMergeForm(command) : null;
  return (op) => runMergeChecks({ ...op, cwd: event?.cwd || process.cwd(), ...(form?.kind === 'merge' ? { target: form } : {}) }, env);
}

export async function main(env = process.env) {
  const startedAt = Date.now();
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
    // 合併指令：CI 檢查、S2-06、S2-10 共用一個時間總額，加起來不超過 hook 的 10 秒（#1364）。其他指令不套用。
    const command = event.tool_name === 'Bash' ? event.tool_input?.command : null;
    const form = typeof command === 'string' ? checkMergeForm(command) : { kind: 'none' };
    const isMerge = form.kind !== 'none' || hasOperation(event, (t) => (detectCheckpoint(t) === 'merge' ? 'merge' : null));
    const budgetMs = isMerge ? MERGE_BUDGET_MS - (Date.now() - startedAt) : NaN;
    return await withGithubBudget(budgetMs, async () => {
      const logDir = defaultLogDir(env);
      // 合併指令的寫法與環境檢查（S2-10，#1364）：放在最前面，擋下時不查 GitHub，CI 檢查與 S2-06 也不會拿到看不懂的編號。
      // 狀態與 [skip-flow] 照現有規則：log-only 或 enforce 不是 true 時只記錄，繼續往下查。
      const early = form.kind === 'violation' ? form : form.kind === 'merge' ? mergeEnvProblem(event, env) : null;
      if (early) {
        const verdict = await runCheck({ id: REVIEW_CHECK_ID, evaluate: () => ({ violation: true, reason: early.reason, message: early.message }) }, event, map, { env });
        if (verdict.action === 'block') {
          if (consumeSkipFlow(logDir, event, HOOK, { skill: null, reason: verdict.reason })) return 0;
          process.stderr.write(`${verdict.message}\n`);
          return 2;
        }
      }
      const loads = readLoads(logDir, event);
      const results = decideCheckpoints(event, map, {
        hasLoaded: (skill) => loads.records.some((r) => r.skill === skill),
        loadUnreadable: () => loads.unreadable,
        // 查 GitHub 的工作目錄一律用事件的 cwd，不用指令裡 cd 之後的目錄（#1364）
        mergeChecks: makeMergeChecks(event, env),
      });
      // 每個受檢查的操作各留一筆紀錄，放行的操作也留（#372）。沒有操作的指令不記。
      let blockMessage = null;
      let blockedResult = null;
      results.forEach((result, index) => {
        if (result.action === 'allow' && !result.op) return;
        appendRecord(decisionLogPath(logDir, event.session_id), {
          ...baseRecord('checkpoint', event),
          checkpoint: result.checkpoint ?? null,
          stage: result.stage ?? null,
          skill: result.skill ?? null,
          reason: result.reason,
          action: result.action,
          op_index: index,
          op_count: results.length,
        });
        if (result.action === 'block' && !blockedResult) {
          blockedResult = result;
          blockMessage = result.message;
        }
      });
      // 定案留言查做了什麼（#665，S1-03、S1-04、S1-05）。各自有狀態，log-only 時只留判斷紀錄。
      const finalBlock = (await runFinalCommentChecks(event, map, { env })).find((r) => r.action === 'block');
      if (finalBlock && !blockedResult) {
        blockedResult = { action: 'block', checkpoint: 'comment', stage: '定案', skill: null, reason: finalBlock.reason };
        blockMessage = finalBlock.message;
      }
      // R-01（#670）：留言提到 Matt 的檔，必須讀過全文。狀態與判斷紀錄由 runCheck 處理。
      if (!blockedResult && isCommentCommand(event)) {
        const r01 = await runCheck(r01Check, event, map, { env });
        if (r01.action === 'block') {
          blockMessage = r01.message;
          blockedResult = { action: 'block', reason: r01.reason, skill: null };
        }
      }
      // R-02（#671）：提案、定案與含提問的留言必須有「依據」段。
      if (!blockedResult && isCommentCommand(event)) {
        const r02 = await runCheck(r02Check, event, map, { env });
        if (r02.action === 'block') {
          blockMessage = r02.message;
          blockedResult = { action: 'block', reason: r02.reason, skill: null };
        }
      }
      // S2-04（#680）：直接推送到 dev 必須擋下，成果只能從合併 PR 併入。指令沒有 git push 時不跑，不留紀錄。
      if (!blockedResult && hasOperation(event, classifyPush)) {
        const s204 = await runCheck(pushDevCheck, event, map, { env });
        if (s204.action === 'block') {
          blockMessage = s204.message;
          blockedResult = { action: 'block', reason: s204.reason, skill: null };
        }
      }
      // S2-11（#1365）：執行 shadcn 只准專案固定的版本與清單內的子指令。指令文字沒有 shadcn 時不跑，不留紀錄。
      if (!blockedResult && typeof command === 'string' && mentionsShadcn(command)) {
        const s211 = await runCheck(shadcnCheck, event, map, { env });
        if (s211.action === 'block') {
          blockMessage = s211.message;
          blockedResult = { action: 'block', reason: s211.reason, skill: null };
        }
      }
      // S2-06（#682）：改到決策紀錄的 PR，合併前必須有擴散清單。不是合併的指令不跑，不留紀錄。
      // checkMergeForm 判定是合併時直接跑，不看重切陳述之後的 detectCheckpoint（註解裡的單引號會讓重切看不到合併，#1364 小建議）。
      if (!blockedResult && (form.kind === 'merge' || hasOperation(event, (t) => (detectCheckpoint(t) === 'merge' ? 'merge' : null)))) {
        const s206 = await runCheck(spreadCheck, event, map, { env });
        if (s206.action === 'block') {
          blockMessage = s206.message;
          blockedResult = { action: 'block', reason: s206.reason, skill: null };
        }
      }
      // S2-10（#1364）：合併前，PR 目前的內容必須有獨立審查的紀錄（CI 的審查留言，或主控的【審查】留言）。不是合併的指令不跑，不留紀錄。
      // 合併前所有查 GitHub 的檢查（CI、S2-06、這一道）共用一個時間總額（MERGE_BUDGET_MS），用完時直接記 github-unavailable。
      if (!blockedResult && form.kind === 'merge') {
        const s210 = await runCheck(reviewCheck, event, map, { env });
        if (s210.action === 'block') {
          blockMessage = s210.message;
          blockedResult = { action: 'block', reason: s210.reason, skill: null };
        }
      }
      // S2-07（#685）：決定查核留言的格式、「畫」的定案留言、建規格的子票，必須有不過期的查核報告。只在 gh 的留言與建票指令跑。
      if (!blockedResult && hasOperation(event, (t) => (detectCheckpoint(t) === 'comment' || detectIssueCreate(t) ? 'issue-write' : null))) {
        const s207 = await runCheck(createAuditCheck(), event, map, { env });
        if (s207.action === 'block') {
          blockMessage = s207.message;
          blockedResult = { action: 'block', reason: s207.reason, skill: null };
        }
      }
      // 使用者寫了 [skip-flow]：放行這一次操作（#312）。note 與 allow 不是違規，不消耗
      const skipped = blockedResult && consumeSkipFlow(logDir, event, HOOK, { skill: blockedResult.skill ?? null, reason: blockedResult.reason });
      if (blockedResult && !skipped) {
        process.stderr.write(`${blockMessage}\n`);
        return 2;
      }
      // enforce 是 false 時，warn 也走 skip-flow 的紀錄，維持原行為
      if (!blockedResult) {
        const warned = results.find((r) => r.action === 'warn');
        if (warned) consumeSkipFlow(logDir, event, HOOK, { skill: warned.skill ?? null, reason: warned.reason });
      }
      // R-06（#676）：操作放行時，在階段的邊界提示對話太長。只提示，不擋下。
      const notice = await contextNotice(event, map, { env });
      if (notice) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: notice.message } })}\n`);
      return 0;
    });
  } catch (e) {
    logError(env, HOOK, event, e);
    warn(String(e?.message ?? e));
    return 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
