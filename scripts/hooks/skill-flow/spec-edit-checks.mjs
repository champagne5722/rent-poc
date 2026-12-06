// S2-05（#681）第二條：規格發佈後又改本文，同一個回合結束前必須在那張規格留一則留言。
// 活動 issue-edit（activity.mjs）記下 `gh issue edit <n> --body` 或 `--body-file`。
// 結束回合時，這個回合（使用者最後一次回覆之後）改過本文的票，如果是規格，後面必須有一筆 comment-issue 對同一張票。
// 程式只查有沒有那則留言，不查留言有沒有列出新增或改掉的決定。不依賴 Claude Code。GitHub 查詢可注入。
import { GithubUnavailable } from './check-lib.mjs';
import { DEFAULT_REPO, fetchIssueWithGh, isSpecIssue } from './completion-checks.mjs';

export const CHECK_ID = 'S2-05';
const EDIT = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*gh\b[^;&|\n]*?\bissue\s+edit\b([^;&|\n]*)/;
const BODY_FLAG = /(?:^|\s)(?:--body|-b|--body-file|-F)(?:=|\s|$)/;

/** 命令的陳述是不是改 issue 本文的 `gh issue edit`。回傳票號，不是回傳 null。 */
export function parseEditTarget(text) {
  const m = String(text).match(EDIT);
  if (!m || !BODY_FLAG.test(` ${String(text)}`)) return null;
  for (const token of m[1].trim().split(/\s+/)) {
    const url = token.match(/\/issues\/(\d+)/);
    if (url) return Number(url[1]);
    const n = token.match(/^#?(\d+)$/);
    if (n) return Number(n[1]);
    if (token.startsWith('-')) break;
  }
  return null;
}

/** 這個回合改過本文、後面沒有對同一張票留言的票號。records 依寫入先後。 */
export function uncommentedEdits(records) {
  const open = new Set();
  for (const r of records) {
    if (r?.type !== 'activity') continue;
    if (r.kind === 'user-reply') open.clear();
    else if (r.kind === 'issue-edit' && Number.isInteger(r.issue)) open.add(r.issue);
    else if (r.kind === 'comment-issue' && Number.isInteger(r.issue)) open.delete(r.issue);
  }
  return [...open].sort((a, b) => a - b);
}

const defaultFetchIssue = (n) => {
  const t = fetchIssueWithGh(DEFAULT_REPO, n);
  if (!t) throw new GithubUnavailable('查不到票');
  return t;
};

/** deps.fetchIssue(number)：回傳 { number, body, labels }，查不到丟 GithubUnavailable。 */
export function createSpecEditCheck({ fetchIssue = defaultFetchIssue } = {}) {
  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      const pending = uncommentedEdits(ctx.records());
      if (pending.length === 0) return { violation: false, reason: 'no-spec-edit' };
      const specs = [];
      for (const n of pending) if (isSpecIssue(await fetchIssue(n))) specs.push(n);
      if (specs.length === 0) return { violation: false, reason: 'not-a-spec' };
      const list = specs.map((n) => `#${n}`).join('、');
      return {
        violation: true,
        reason: 'spec-edited-without-comment',
        message: [
          `結束回合被擋下（S2-05）：這個回合改了規格 ${list} 的本文，但沒有在那張規格留言。`,
          '缺少：一則留言，列出這次新增或改掉的決定（票號或 ADR 編號）。',
          `補法：用 \`gh issue comment ${specs[0]} --body-file -\` 在規格留一則留言，寫出新增或改掉的決定。`,
        ].join('\n'),
      };
    },
  };
}
