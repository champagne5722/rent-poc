// S2-06（#682，規格 #658）：改到決策紀錄（docs/adr）的 PR，合併之前必須有擴散清單。
// 檢查點閘門在合併指令（gh pr merge、合併 API）之前查三件事：
// 1. PR 改到哪些 ADR；2. 哪些規格與開著的票引用它（指令 adr-spread.mjs 用同一份函式）；
// 3. PR 本文的「擴散清單」每一項都在，而且有處理結果。
// 限制：使用者用定案留言改掉決定、沒有改決策紀錄時，程式查不到，這一種靠 S1-04 與決定查核。
// 不依賴 Claude Code。GitHub 查詢可注入，測試不連線。查不到時 runCheck 放行並留 github-unavailable。
import { spawnSync } from 'node:child_process';
import { changedAdrIds, checkSpreadList, referencingIssues, SPREAD_HEADING } from './adr-spread-lib.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { DEFAULT_REPO } from './completion-checks.mjs';
import { parseMergeTarget } from './merge-check.mjs';

export const CHECK_ID = 'S2-06';
// 閘門的 hook 逾時是 10 秒，CI 檢查（merge-check.mjs）最多用 6 秒，所以這道檢查全部的 gh 呼叫合計只給 3 秒。
// 環境變數 SKILL_FLOW_MERGE_TIMEOUT_MS 有值時，每次呼叫用那個值（測試用）。超過時算查不到，放行。
export const SPREAD_BUDGET_MS = 3000;

function gh(args, { cwd, env = process.env, deadline } = {}) {
  const fixed = Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) : null;
  const timeout = fixed ?? (deadline ? deadline - Date.now() : SPREAD_BUDGET_MS);
  if (timeout <= 0) throw new GithubUnavailable('gh 逾時');
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout, killSignal: 'SIGKILL', env, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new GithubUnavailable(`gh ${args[0]} 失敗：${r.error?.code ?? r.status}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new GithubUnavailable('gh 輸出不是 JSON');
  }
}

/** 正式用的 PR 查詢：回傳 { number, body, files: [{ path, status }] }。查不到丟 GithubUnavailable。 */
export function ghFetchPr({ selector, repo = DEFAULT_REPO, cwd, env, deadline } = {}) {
  const view = gh(['pr', 'view', ...(selector ? [selector] : []), '-R', repo, '--json', 'number,body'], { cwd, env, deadline });
  const pages = gh(['api', `repos/${repo}/pulls/${view.number}/files`, '--paginate', '--slurp'], { cwd, env, deadline });
  const files = pages.flat().map((f) => ({ path: f.filename, status: f.status, previous_filename: f.previous_filename }));
  return { number: view.number, body: view.body ?? '', files };
}

/** 正式用的票查詢：本文提到這份 ADR 的票（開著的與已關的）。 */
export function ghFetchIssues(id, { repo = DEFAULT_REPO, cwd, env, deadline } = {}) {
  return gh(['issue', 'list', '-R', repo, '--state', 'all', '--search', `ADR-${id}`, '--limit', '300', '--json', 'number,title,state,body'], { cwd, env, deadline });
}

/**
 * 這個 PR 的擴散項目：{ adrs: [編號], rows: [{ number, title, state }] }。檢查與指令共用。
 * fetchIssues 可以是 async。
 */
export async function spreadRows(pr, fetchIssues, opts) {
  const adrs = changedAdrIds(pr.files);
  const seen = new Map();
  for (const id of adrs) for (const r of referencingIssues(await fetchIssues(id, opts), id)) if (!seen.has(r.number)) seen.set(r.number, r);
  return { adrs, rows: [...seen.values()].sort((a, b) => a.number - b.number) };
}

const PROBLEM_TEXT = { 'item-missing': '清單上沒有這一項', 'item-no-result': '沒有處理結果', 'unaffected-no-reason': '寫了「不受影響」但沒有理由' };

function message(pr, adrs, rows, result) {
  const lines = [`合併被擋下：PR #${pr.number} 改到決策紀錄 ${adrs.map((a) => `ADR-${a}`).join('、')}，PR 本文的「${SPREAD_HEADING}」不完整。`];
  if (result.reason === 'no-spread-list') lines.push(`缺少：PR 本文沒有「${SPREAD_HEADING}」段落。`);
  else lines.push('缺少：', ...result.problems.map((p) => `- #${p.number}：${PROBLEM_TEXT[p.problem]}`));
  lines.push(
    `補法：1. 執行 \`node scripts/hooks/skill-flow/adr-spread.mjs --pr ${pr.number}\`，取得範本。`,
    '2. 把範本貼進 PR 本文，每一項的處理結果寫「已改」，或「不受影響：理由」。',
    `3. 用 \`gh pr edit ${pr.number} --body-file <檔>\` 更新本文，再重新合併。`,
  );
  if (rows.length === 0) lines.push('這份決策紀錄目前沒有引用它的規格與開著的票，段落寫「沒有」即可。');
  return lines.join('\n');
}

/** S2-06 的判斷函式：{ id, evaluate }，與 runCheck、trial-run 收的檢查相同。 */
export function createSpreadCheck({ fetchPr = ghFetchPr, fetchIssues = ghFetchIssues } = {}) {
  return {
    id: CHECK_ID,
    async evaluate(event) {
      const command = event?.tool_name === 'Bash' ? event.tool_input?.command : null;
      if (typeof command !== 'string') return { violation: false, reason: 'not-applicable' };
      const cwd = event.cwd || process.cwd();
      const ops = findOperations(command, (t) => (detectCheckpoint(t) === 'merge' ? 'merge' : null), { cwd });
      if (ops.length === 0) return { violation: false, reason: 'not-a-merge' };
      const deadline = Date.now() + SPREAD_BUDGET_MS;
      let sawAdr = false;
      for (const op of ops) {
        const { selector, repo } = parseMergeTarget(op.text);
        const opts = { selector, repo: repo ?? DEFAULT_REPO, cwd: op.cwd, deadline };
        const pr = await fetchPr(opts);
        if (changedAdrIds(pr.files).length === 0) continue;
        sawAdr = true;
        const { adrs, rows } = await spreadRows(pr, fetchIssues, opts);
        const result = checkSpreadList(pr.body, rows);
        if (!result.ok) return { violation: true, reason: result.reason, message: message(pr, adrs, rows, result) };
      }
      return { violation: false, reason: sawAdr ? 'spread-ok' : 'no-adr-change' };
    },
  };
}

export default createSpreadCheck();
