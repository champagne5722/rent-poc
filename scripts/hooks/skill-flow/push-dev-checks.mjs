// S2-04（#680，規格 #658）：成果只能從合併 PR 併入 `dev`。
// 檢查點閘門在 Bash 指令送出前看每一個 `git push`：目標分支是 `dev` 就違規。推送到其他分支（功能分支、整合分支）一律放行。
// 不連 GitHub。沒寫分支的 `git push` 看目前分支，目前分支由 `currentBranch(cwd)` 查（可注入），查不到或事件沒有 cwd 時放行。
// 不依賴 Claude Code：輸入事件，輸出判斷。
import { execFileSync } from 'node:child_process';
import { findOperationsOrWhole } from './command-ops.mjs';
import { capMessage } from './lib.mjs';

export const CHECK_ID = 'S2-04';
export const PROTECTED_BRANCH = 'dev';

const PUSH_STATEMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*git\s/;
// 這些選項後面跟著一個值，值不是遠端或分支。
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
const PUSH_OPTS_WITH_VALUE = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec', '--signed']);

/** 把一個陳述切成詞，引號內的空白不切，去掉引號。 */
function tokenize(text) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const normalizeBranch = (ref) => ref.replace(/^\+/, '').replace(/^refs\/heads\//, '');

/**
 * 解析一個陳述。不是 `git push` 時回傳 null。
 * 回傳 { branches, implicit, all }：branches 是目標分支（沒寫分支時為空），implicit 表示沒寫分支，all 表示 --all 或 --mirror。
 */
export function pushTargets(statement) {
  const tokens = tokenize(statement.trim());
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  if (tokens[i] !== 'git') return null;
  i += 1;
  while (i < tokens.length && tokens[i].startsWith('-')) i += GIT_OPTS_WITH_VALUE.has(tokens[i]) ? 2 : 1;
  if (tokens[i] !== 'push') return null;
  i += 1;
  const positional = [];
  let all = false;
  let tags = false;
  for (; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--all' || t === '--mirror') all = true;
    else if (t === '--tags') tags = true;
    else if (PUSH_OPTS_WITH_VALUE.has(t)) i += 1;
    else if (t.startsWith('-') && t !== '-') continue;
    else positional.push(t);
  }
  const refspecs = positional.slice(1);
  const branches = refspecs.map((r) => normalizeBranch(r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r));
  return { branches, implicit: refspecs.length === 0 && !all && !(tags && positional.length <= 1), all };
}

/** 一個陳述是 git push 時回傳 'git-push'，否則 null。 */
export const classifyPush = (t) => (PUSH_STATEMENT.test(t) && pushTargets(t) ? 'git-push' : null);

/** 指令裡每一個 git push 操作。heredoc 內文與引號內的字不算。檢查點閘門用它決定跑不跑 S2-04。 */
export const pushOps = (command, cwd = process.cwd()) => findOperationsOrWhole(command, classifyPush, { cwd });

/** 預設的目前分支查詢：在 cwd 執行 git。查不到時回傳 null。 */
export function gitCurrentBranch(cwd) {
  try {
    const out = execFileSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const MESSAGE = capMessage([
  '直接推送到 `dev` 被擋下。成果必須經合併 PR 併入 `dev`，合併前會跑 CI。',
  '補法：1. 把成果推到功能分支或整合分支，例如 `git push origin <分支>`。2. 開 PR，目標分支是 `dev`。3. CI 通過後，用 `gh pr merge <編號> --auto --merge --subject "合併 #<票號>：<摘要>（PR <編號>）"` 併入，一次一張。',
]);

/** S2-04 的判斷函式：{ id, evaluate }，與 runCheck、trial-run 收的檢查相同。 */
export function createPushDevCheck({ currentBranch = gitCurrentBranch } = {}) {
  return {
    id: CHECK_ID,
    evaluate(event) {
      const command = event?.tool_name === 'Bash' ? event.tool_input?.command : null;
      if (typeof command !== 'string') return { violation: false, reason: 'not-applicable' };
      const ops = pushOps(command, event.cwd || process.cwd());
      if (ops.length === 0) return { violation: false, reason: 'not-a-push' };
      let unknown = false;
      for (const op of ops) {
        const t = pushTargets(op.text);
        if (t.all || t.branches.includes(PROTECTED_BRANCH)) return { violation: true, reason: 'push-to-dev', message: MESSAGE };
        if (!t.implicit && !t.branches.includes('HEAD')) continue;
        // 沒寫分支或寫 HEAD：推的是目前分支。事件沒有 cwd 時（上線前試跑）查不到，放行。
        const branch = event.cwd ? currentBranch(op.cwd) : null;
        if (!branch) unknown = true;
        else if (branch === PROTECTED_BRANCH) return { violation: true, reason: 'push-to-dev', message: MESSAGE };
      }
      return { violation: false, reason: unknown ? 'branch-unknown' : 'push-not-to-dev' };
    },
  };
}

export default createPushDevCheck();
