// S2-05（#681，規格 #658）：規格與票必須標出依據。
// 建 issue 時，如果這個對話載入過 to-spec 或 to-tickets，本文必須有一行「依據的決定：」。
// 那一行列出票號（#<n>）與決策紀錄的編號（ADR-<n>），沒有決策紀錄時寫「沒有」。
// 程式查三件事：有這一行、列了東西或寫「沒有」、列出的票與決策紀錄查得到。內容對不對由使用者看。
// 不依賴 Claude Code。GitHub 查詢與決策紀錄查詢可注入，測試不連線。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { basisLine, parseBasis } from './basis-line-parse.mjs';
import { detectIssueCreate } from './artifact-gate-lib.mjs';
import { GithubUnavailable, REPO as DEFAULT_REPO, ghIssueExists } from './gh-lib.mjs';
import { commentBodyHead } from './checkpoint-lib.mjs';
import { findOperationsOrWhole } from './command-ops.mjs';
import { isMapIssue } from './completion-checks.mjs';
import { fetchTicketWithGh } from './precondition-lib.mjs';
import { PREFIX_WORDS, argsOf, commandName, rawOf, shellWords, skipPrefix } from './shell-text.mjs';
import { cleanGitEnv } from './skill-approval.mjs';

export { basisLine, parseBasis };

export const CHECK_ID = 'S2-05';
export const OWNER_SKILLS = ['to-spec', 'to-tickets'];
const EXPLAIN = '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。補上之後必須整個指令重做。';
/** gh 的全域旗標（-R owner/repo 等）之後的第一個字的位置。 */
function afterGlobalFlags(tokens) {
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) i += /^(?:-R|--repo)$/.test(tokens[i]) ? 2 : 1;
  return i;
}

/**
 * 這個陳述實際執行的是不是建 issue（#1413）。用 shellWords 看實際執行的程式與參數，不用正規式比對整段文字，
 * 所以 echo、grep、寫檔的內容、gh 的留言本文裡提到 `gh issue create` 不算。
 * 陳述開頭的區塊前綴（do、then、else、if、while、until、{、!、time、env…）與函式定義的 `function f {` 略過，
 * 所以寫在函式、for、while、if 裡的開票也認得。
 */
export function detectIssueCreateWords(text) {
  if (!String(text).includes('gh')) return false; // 沒有 gh 這兩個字就不是開票，不必拆解
  let words;
  try {
    words = shellWords(text);
  } catch {
    return false;
  }
  let args = skipPrefix(argsOf(words), true);
  if (rawOf(args[0]) === 'function') {
    const open = args.findIndex((w) => rawOf(w) === '{');
    if (open < 0) return false;
    args = skipPrefix(args.slice(open + 1), true);
  }
  if (args.length === 0 || commandName(args[0]) !== 'gh') return false;
  const tokens = args.map(rawOf);
  const i = afterGlobalFlags(tokens);
  if (tokens[i] === 'issue' && tokens[i + 1] === 'create') return true;
  return tokens[i] === 'api' && detectIssueCreate(`gh ${tokens.slice(i).join(' ')}`);
}

const escapeWord = (w) => w.replace(/[{}!]/g, '\\$&');
const PREFIX_RE = new RegExp(`^\\s*(?:(?:${[...PREFIX_WORDS].map(escapeWord).join('|')})\\s+)+`);
/** 去掉陳述開頭的區塊前綴與函式定義，留下從 gh（或開頭的環境變數）起算的文字。讀本文與上層票號用。 */
const stripBlockPrefix = (text) => String(text).replace(/^\s*function\s+\S+\s*\{\s*/, '').replace(PREFIX_RE, '');

/** 這次工具呼叫裡每一個建 issue 的操作的本文。內文讀不到時 body 是 null。nested 是 true 表示以前的正規式認不出、現在才認得的寫法（函式、迴圈、條件裡）。 */
export function createOps(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  const classify = (t) => (detectIssueCreate(t) || detectIssueCreateWords(t) ? 'issue-create' : null);
  const ops = findOperationsOrWhole(command, classify, { cwd });
  return ops.map((op) => {
    const nested = !detectIssueCreate(op.text);
    const text = nested ? stripBlockPrefix(op.text) : op.text;
    return { cwd: op.cwd, nested, parent: parentOf(text), body: commentBodyHead(text, { cwd: op.cwd, heredoc: op.heredoc, written: op.written, vars: op.vars, piped: op.piped, limit: Infinity }) };
  });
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

const ORIGIN_DEV = 'origin/dev';
const gitRunReal = (args, { cwd, env }) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
/** 本機記錄的 origin/dev 底下 docs/adr 的檔名。不連網路，清掉 GIT_ 開頭的環境變數。讀不到（沒有這個分支記錄、不是 git 倉庫、git 失敗）時回傳 null。 */
function originDevAdrNames(root, gitRun) {
  try {
    return String(gitRun(['ls-tree', '--name-only', `${ORIGIN_DEV}:docs/adr`], { cwd: root, env: cleanGitEnv() })).split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * 正式用的決策紀錄查詢（#1413）。先查目前資料夾的 docs/adr；沒有時再查本機記錄的 origin/dev，不連網路。
 * 回傳 { found, originChecked }：originChecked 是 true 表示 origin/dev 讀得到、也查過。找不到 docs/adr 時丟 GithubUnavailable（無從判斷，放行）。
 */
export function lookupAdr(id, { cwd = process.cwd(), gitRun = gitRunReal } = {}) {
  const root = repoRootOf(cwd);
  if (!root) throw new GithubUnavailable('找不到 docs/adr');
  if (fs.readdirSync(path.join(root, 'docs', 'adr')).some((f) => f.startsWith(`${id}-`))) return { found: true, originChecked: false };
  const names = originDevAdrNames(root, gitRun);
  if (names === null) return { found: false, originChecked: false };
  return { found: names.some((f) => f.startsWith(`${id}-`)), originChecked: true };
}

/** 舊介面：只回傳有沒有。 */
export const fsAdrExists = (id, opts) => lookupAdr(id, opts).found;

const fail = (reason, lines) => ({ violation: true, reason, message: [`建 issue 被擋下（${CHECK_ID}）：${lines[0]}`, ...lines.slice(1), EXPLAIN].join('\n') });
const NESTED_HOW = '補法：改成直接開票的寫法，本文檔案先寫好，指令只有一個 `gh issue create`，不放在函式或迴圈裡。可以照抄：`gh issue create --title "<標題>" --body-file <本文檔案的完整路徑>`；本文檔案裡要有一行「依據的決定：…」。一次開多張時，一張一個指令。';
const HOW = '補法：在本文加一行「依據的決定：」，列出票號與決策紀錄編號，例如「依據的決定：#658，ADR-0009」。沒有決策紀錄時寫「依據的決定：沒有」。';

/** deps.issueExists(number, { cwd })、deps.adrExists(id, { cwd }) 可注入，查不到時丟 GithubUnavailable。adrExists 回傳 boolean，或 { found, originChecked }。 */
export function createBasisLineCheck({ issueExists = ghIssueExists, adrExists = lookupAdr, fetchParent = ghFetchParent } = {}) {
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
        if (typeof op.body !== 'string') {
          if (op.nested) return fail('nested-issue-create', ['`gh issue create` 寫在函式、`for`、`while`、`if` 這類結構裡，程式讀不到本文，無法確認有沒有「依據的決定：」那一行。', '缺少：直接開票的寫法（本文檔案的路徑，或 heredoc 寫死在指令裡）。', NESTED_HOW]);
          continue;
        }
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
          const found = await adrExists(id, { cwd: op.cwd });
          if (found === true || found?.found === true) continue;
          const checkedOrigin = found?.originChecked === true;
          return fail('basis-adr-not-found', [
            checkedOrigin ? `「依據的決定：」列出的 ADR-${id} 在目前資料夾的 docs/adr 與本機記錄的 origin/dev 都查不到。` : `「依據的決定：」列出的 ADR-${id} 在目前資料夾的 docs/adr 查不到，也沒有查到 origin/dev（這個資料夾讀不到本機的 origin/dev 記錄）。`,
            '缺少：存在的決策紀錄編號。',
            '補法：確認編號，改成 docs/adr 底下檔名開頭的四位數編號。決策紀錄剛併入 `dev` 時，先執行 `git fetch origin dev` 更新本機記錄，再重做。',
          ]);
        }
      }
      return { violation: false, reason: sawBody ? 'basis-ok' : 'body-unreadable' };
    },
  };
}
