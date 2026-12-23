// PreToolUse hook（不設 matcher，涵蓋全部工具）：S1-01（#664，規格 #658）。
// 每次工具呼叫都留一筆紀錄，出錯時查得到主控走了哪一條路。紀錄只含工具名稱與發出者（agent_id、agent_type）。
// 預設的動作是放行。這一條沒有擋下的條件，所以沒有試跑與「擋下」的步驟。
// 「輸出工具」表在對照表的 outputTools：哪些工具把東西交給使用者，各自套用哪一條規則。表上沒有的工具只記錄。
// 目前只有 record 一條規則（放行並記錄）。之後某一種工具出錯時，照 README 的步驟在表上加規則。
// S1-01 永遠放行。S1-02（#667）對輸出工具表有 checks 欄的工具查圖的來源檔，狀態是 block 時結束碼 2。
// R-05（#674）對 AskUserQuestion 查題目與選項在票上，狀態是 block 時結束碼 2。
// 出錯時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghFetchComments, ghFetchCommentsMany } from './atlas-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { createCommentStore } from './comment-store.mjs';
import { githubBudgetMs, withGithubBudget } from './gh-lib.mjs';
import { createAtlasFreshCheck, createAtlasPublishCheck } from './atlas-fresh-checks.mjs';
import { createDiagramSourceCheck } from './diagram-source-checks.mjs';
import { defaultLogDir, loadMap, logError, readStdinJson } from './lib.mjs';
import { createQuestionChecks } from './ticket-text-checks.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';

export const CHECK_ID = 'S1-01';
const DIAGRAM_CHECK_ID = 'S1-02';

/** 在「輸出工具」表找工具。回傳表上的一列，沒有時回傳 null。 */
export function findOutputTool(map, toolName) {
  if (typeof toolName !== 'string') return null;
  for (const row of map?.outputTools?.tools ?? []) {
    try {
      if (new RegExp(row.match).test(toolName)) return row;
    } catch {
      // 壞掉的樣式略過
    }
  }
  return null;
}

/** 判斷函式：永遠不違規。原因代號寫出走了哪一條路。 */
export function evaluate(event, ctx) {
  const row = findOutputTool(ctx.map, event?.tool_name);
  return { violation: false, reason: row ? `output-tool-${String(row.rule).replace(/[^a-z0-9-]/g, '') || 'unknown'}` : 'not-in-table' };
}

export const check = { id: CHECK_ID, evaluate, recordTool: true };

export async function main(env = process.env) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'tool-gate', null, input.error);
      return 0;
    }
    const map = loadMap(env.SKILL_FLOW_MAP || undefined);
    return await withGithubBudget(githubBudgetMs(event), () => runGates(event, map, env));
  } catch (e) {
    logError(env, 'tool-gate', event, e);
  }
  return 0;
}

async function runGates(event, map, env) {
  // 發佈圖冊頁面前的 S2-02 與 S1-09 共用同一份留言快取（#1346）：同一張票只查一次
  const store = createCommentStore({ fetchComments: ghFetchComments, fetchMany: ghFetchCommentsMany });
  {
    await runCheck(check, event, map, { env });
    // 輸出工具表的 checks 欄寫了 S1-02 的工具，另外查圖的來源檔（#667）。
    if (findOutputTool(map, event.tool_name)?.checks?.includes(DIAGRAM_CHECK_ID)) {
      const r = await runCheck(createDiagramSourceCheck(), event, map, { env });
      if (r.action === 'block' && !consumeSkipFlow(defaultLogDir(env), event, 'tool-gate', { reason: r.reason, check: DIAGRAM_CHECK_ID })) {
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
    }
    // 發佈設計圖冊的頁面之前，另查高層設計圖比依據舊（#678，S2-02）。
    if (findOutputTool(map, event.tool_name)?.checks?.includes('S2-02')) {
      const r = await runCheck(createAtlasFreshCheck({ store }).s202, event, map, { env });
      if (r.action === 'block' && !consumeSkipFlow(defaultLogDir(env), event, 'tool-gate', { reason: r.reason, check: 'S2-02' })) {
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
    }
    // 發佈設計圖冊的頁面之前，S1-09 也要通過：這個對話送過定案留言的票答「畫，放圖冊」，目錄必須有那一列。
    if (findOutputTool(map, event.tool_name)?.checks?.includes('S2-02')) {
      const r = await runCheck(createAtlasPublishCheck({ store }), event, map, { env });
      if (r.action === 'block' && !consumeSkipFlow(defaultLogDir(env), event, 'tool-gate', { reason: r.reason, check: 'S1-09' })) {
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
    }
    // R-05（#674）：提問工具的題目與選項必須先寫到票上
    if (event.tool_name === 'AskUserQuestion') {
      const r = await runCheck(createQuestionChecks().r05, event, map, { env });
      if (r.action === 'block' && !consumeSkipFlow(defaultLogDir(env), event, 'tool-gate', { reason: r.reason, check: 'R-05' })) {
        process.stderr.write(`${r.message}\n`);
        return 2;
      }
    }
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
