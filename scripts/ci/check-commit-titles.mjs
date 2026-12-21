// CI：PR 內每個 commit 的標題必須以 `#<數字>` 或「合併」開頭，合併 commit 另得以 `Merge ` 開頭（#732）。
// 原因：rebase 時 git 會把 `#` 開頭的標題行當成註解刪掉，commit 因此沒有標題（#719 的回顧留言 7462587841）。
// 規則：
//   只有一個上層 commit：標題以 `#<數字>` 或「合併」開頭。
//   合併 commit（兩個以上上層）：標題以「合併」、`Merge ` 或 `#<數字>` 開頭（2026-12-21 起得以票號開頭）。
//   標題是空的：一律失敗。
// 用法：BASE_SHA=<base> HEAD_SHA=<head> node scripts/ci/check-commit-titles.mjs
// 失敗時列出每個不合格的 commit 與它的標題，結束碼 1。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ISSUE_TITLE = /^#\d+/;
const MERGE_TITLE = /^(?:合併|Merge )/;

/** 判斷一個 commit。回傳 null（合格）或不合格的原因。 */
export function judgeTitle({ title, parents }) {
  const t = String(title ?? '').trim();
  if (!t) return '標題是空的';
  if (parents >= 2) return MERGE_TITLE.test(t) || ISSUE_TITLE.test(t) ? null : '合併 commit 的標題必須以「合併」、Merge 或 #<票號> 開頭';
  return ISSUE_TITLE.test(t) || t.startsWith('合併') ? null : '標題必須以 #<票號> 或「合併」開頭';
}

/** 列出 base 之後、head 以內的每個 commit。 */
export function listCommits(base, head, cwd = process.cwd()) {
  const out = execFileSync('git', ['log', '--format=%H%x1f%P%x1f%s%x1e', `${base}..${head}`], { cwd, encoding: 'utf8' });
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter((r) => r.length > 0)
    .map((r) => {
      const [sha, parents, title] = r.split('\x1f');
      return { sha, parents: parents.split(' ').filter(Boolean).length, title: title ?? '' };
    });
}

/** 回傳不合格的 commit：[{ sha, title, reason }]。 */
export function findBadCommits(commits) {
  return commits.flatMap((c) => {
    const reason = judgeTitle(c);
    return reason ? [{ sha: c.sha, title: c.title, reason }] : [];
  });
}

export function main(env = process.env, out = console) {
  const { BASE_SHA: base, HEAD_SHA: head } = env;
  if (!base || !head) {
    out.error('缺少 BASE_SHA 或 HEAD_SHA');
    return 1;
  }
  const bad = findBadCommits(listCommits(base, head));
  if (bad.length === 0) {
    out.log('每個 commit 的標題都合格。');
    return 0;
  }
  out.error(`有 ${bad.length} 個 commit 的標題不合格：`);
  for (const b of bad) out.error(`- ${b.sha.slice(0, 8)} 「${b.title}」：${b.reason}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
