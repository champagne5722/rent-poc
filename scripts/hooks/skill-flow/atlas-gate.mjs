// PreToolUse hook（matcher: Bash）：S1-08、S1-09、S1-10 圖的答案與設計圖冊（#666）。
// 關票之前跑 S1-08、S1-09，以及 S1-06 每次都查的列（#668）。git commit 之前跑 S1-10。其他指令直接放行，不留紀錄。
// 每道檢查的狀態在對照表的 `checks`。狀態是 log-only 或 enforce 不是 true 時只記錄，不擋下。
// 輸入：標準輸入的 JSON。輸出：要擋時結束碼 2 加 stderr 訊息，其他情況結束碼 0。
// hook 自身出錯、對照表讀不到、查不到 GitHub 時一律放行並留紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAtlasChecks, ghFetchComments, ghFetchCommentsMany } from './atlas-checks.mjs';
import { createCommentStore } from './comment-store.mjs';
import { createAuditCheck } from './decision-audit-checks.mjs';
import { createAtlasUpdateCheck } from './atlas-update-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { githubBudgetMs, withGithubBudget } from './gh-lib.mjs';
import { createProofChecks } from './proof-checks.mjs';
import { defaultLogDir, loadMapChecked, logError, readStdinJson } from './lib.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';

const HOOK = 'atlas-gate';
const CLOSE = /(?:^|[;&|(\n]\s*)(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*gh\b[^;&|\n]*\b(?:issue\s+close|api\b[^;&|\n]*issues\/\d+)/;
const COMMIT = /(?:^|[;&|(\n]\s*)git\s+commit\b/;

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, HOOK, null, input.error);
      return 0;
    }
    const command = event.tool_name === 'Bash' ? event.tool_input?.command : null;
    if (typeof command !== 'string' || !(CLOSE.test(command) || COMMIT.test(command))) return 0;
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, HOOK, event, error);
      return 0;
    }
    // 同一次關票，S1-08、S1-09 與 S1-06 共用一份留言快取，同一張票只查一次（#1346）
    const store = createCommentStore({ fetchComments: ghFetchComments, fetchMany: ghFetchCommentsMany });
    const checks = createAtlasChecks({ store });
    const todo = [...(CLOSE.test(command) ? [checks.s108, checks.s109, createProofChecks({ store }).s106] : []), ...(COMMIT.test(command) ? [checks.s110, createAtlasUpdateCheck(), createAuditCheck()] : [])];
    // 關票與提交前查 GitHub 的時間總額共用一份（#1346）：hook 的逾時是 10 秒
    return await withGithubBudget(githubBudgetMs(event), async () => {
      for (const check of todo) {
        const r = await runCheck(check, event, map, { env });
        if (r.action !== 'block') continue;
        if (consumeSkipFlow(defaultLogDir(env), event, HOOK, { reason: r.reason, check: check.id })) continue;
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
      return 0;
    });
  } catch (e) {
    logError(env, HOOK, event, e);
    return 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
