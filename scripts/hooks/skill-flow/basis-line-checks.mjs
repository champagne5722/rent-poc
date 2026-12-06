// S2-05（#681，規格 #658）：規格與票必須標出依據。
// 建 issue 時，如果這個對話載入過 to-spec 或 to-tickets，本文必須有一行「依據的決定：」。
// 那一行列出票號（#<n>）與決策紀錄的編號（ADR-<n>），沒有決策紀錄時寫「沒有」。
// 程式查三件事：有這一行、列了東西或寫「沒有」、列出的票與決策紀錄查得到。內容對不對由使用者看。
// 不依賴 Claude Code。GitHub 查詢與決策紀錄查詢可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { basisLine, parseBasis } from './basis-line-parse.mjs';
import { detectIssueCreate } from './artifact-gate-lib.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { commentBodyHead } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { DEFAULT_REPO, isMapIssue } from './completion-checks.mjs';
import { fetchTicketWithGh } from './precondition-lib.mjs';

export { basisLine, parseBasis };

export const CHECK_ID = 'S2-05';
export const OWNER_SKILLS = ['to-spec', 'to-tickets'];
const EXPLAIN = '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。補上之後必須整個指令重做。';
const GH_TIMEOUT_MS = 6000;
/** 這次工具呼叫裡每一個建 issue 的操作的本文。內文讀不到時 body 是 null。 */
export function createOps(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  const classify = (t) => (detectIssueCreate(t) ? 'issue-create' : null);
  let ops;
  try {
    ops = findOperations(command, classify, { cwd });
  } catch {
    ops = classify(command) ? [{ kind: 'issue-create', text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
  return ops.map((op) => ({ cwd: op.cwd, parent: parentOf(op.text), body: commentBodyHead(op.text, { cwd: op.cwd, heredoc: op.heredoc, written: op.written, limit: Infinity }) }));
}

/** 正式用的查詢：票存在回傳 true，確定不存在回傳 false，查不到丟 GithubUnavailable。 */
export function ghIssueExists(number, { repo = DEFAULT_REPO, cwd, env = process.env } = {}) {
  const r = spawnSync('gh', ['issue', 'view', String(number), '-R', repo, '--json', 'number'], { cwd, encoding: 'utf8', timeout: GH_TIMEOUT_MS, killSignal: 'SIGKILL', env });
  if (r.error) throw new GithubUnavailable(`gh issue view 失敗：${r.error.code ?? 'error'}`);
  if (r.status === 0) return true;
  if (/Could not resolve to an issue|not found|HTTP 404/i.test(String(r.stderr))) return false;
  throw new GithubUnavailable(`gh issue view 失敗：${r.status}`);
}

/** 建 issue 的指令帶 --parent <n> 時的上層票號。沒有回傳 null。 */
export function parentOf(text) {
  const m = String(text).match(/--parent(?:=|\s+)#?(\d+)\b/);
  return m ? Number(m[1]) : null;
}

/** 正式用的上層票查詢：回傳 { labels }，查不到丟 GithubUnavailable。 */
export function ghFetchParent(number, { repo = DEFAULT_REPO, env = process.env } = {}) {
  const t = fetchTicketWithGh(repo, number, env);
  if (!t) throw new GithubUnavailable('查不到上層票');
  return t;
}

const repoRootOf = (cwd) => {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'docs', 'adr'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

/** 正式用的決策紀錄查詢：docs/adr 底下有以編號開頭的檔。找不到 docs/adr 時丟 GithubUnavailable（無從判斷，放行）。 */
export function fsAdrExists(id, { cwd = process.cwd() } = {}) {
  const root = repoRootOf(cwd);
  if (!root) throw new GithubUnavailable('找不到 docs/adr');
  return fs.readdirSync(path.join(root, 'docs', 'adr')).some((f) => f.startsWith(`${id}-`));
}

const fail = (reason, lines) => ({ violation: true, reason, message: [`建 issue 被擋下（${CHECK_ID}）：${lines[0]}`, ...lines.slice(1), EXPLAIN].join('\n') });
const HOW = '補法：在本文加一行「依據的決定：」，列出票號與決策紀錄編號，例如「依據的決定：#658，ADR-0009」。沒有決策紀錄時寫「依據的決定：沒有」。';

/** deps.issueExists(number, { cwd })、deps.adrExists(id, { cwd }) 可注入，查不到時丟 GithubUnavailable。 */
export function createBasisLineCheck({ issueExists = ghIssueExists, adrExists = fsAdrExists, fetchParent = ghFetchParent } = {}) {
  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      const ops = createOps(event);
      if (ops.length === 0) return { violation: false, reason: 'not-issue-create' };
      if (!OWNER_SKILLS.some((s) => ctx.hasLoaded(s))) return { violation: false, reason: 'not-spec-or-ticket' };
      let sawBody = false;
      for (const op of ops) {
        // 地圖的子票不是規格拆出的票，不適用（#681 試跑加入，#611 的上層是地圖 #610）
        if (op.parent !== null && isMapIssue(await fetchParent(op.parent, { cwd: op.cwd }))) return { violation: false, reason: 'map-child' };
        if (typeof op.body !== 'string') continue;
        sawBody = true;
        const line = basisLine(op.body);
        if (line === null) {
          return fail('no-basis-line', ['這張規格或票的本文沒有「依據的決定：」那一行。', '缺少：一行「依據的決定：」。', HOW]);
        }
        const basis = parseBasis(line);
        if (!basis.none && basis.issues.length === 0 && basis.adrs.length === 0) {
          return fail('basis-line-empty', ['「依據的決定：」那一行沒有列出任何票號或決策紀錄編號。', '缺少：票號（例如 `#658`）、決策紀錄編號（例如 `ADR-0009`），或「沒有」。', HOW]);
        }
        for (const n of basis.issues) {
          if (!(await issueExists(n, { cwd: op.cwd }))) {
            return fail('basis-issue-not-found', [`「依據的決定：」列出的票 #${n} 查不到。`, '缺少：存在的票號。', '補法：確認票號，改成正確的票號。']);
          }
        }
        for (const id of basis.adrs) {
          if (!adrExists(id, { cwd: op.cwd })) {
            return fail('basis-adr-not-found', [`「依據的決定：」列出的 ADR-${id} 在 docs/adr 查不到。`, '缺少：存在的決策紀錄編號。', '補法：確認編號，改成 docs/adr 底下檔名開頭的四位數編號。']);
          }
        }
      }
      return { violation: false, reason: sawBody ? 'basis-ok' : 'body-unreadable' };
    },
  };
}
