// CI 的流程紀錄檢查（#1110）。工作名稱 skill-flow-commit-records。
// 輸入：環境變數 BASE_SHA 與 HEAD_SHA。在 git repo 內執行（cwd）。
// 規則：BASE_SHA..HEAD_SHA 內每個非合併 commit 必須有 Skill-Flow-Record trailer。讀法照 COMMIT-RECORDS.md。
// 擋下（依據 #1110 留言 7886755363）：有不合格的 commit 結束碼 1，用 ::error:: 與 job summary 列出；全部合格結束碼 0。
// 檢查自身出錯也結束碼 1（同 #311 的 CI 規則），留 ::error::。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTrailers } from './ci-protected-check.mjs';

/** commits：[{ sha, title, trailers }]。回傳沒有 Skill-Flow-Record 的 commit。 */
export function findMissing(commits) {
  return commits.filter((c) => parseTrailers(c.trailers).record === null);
}

export function formatReport(commits, missing) {
  const lines = [];
  if (commits.length === 0) lines.push('流程紀錄檢查：PR 內沒有非合併 commit。');
  else if (missing.length === 0) lines.push(`流程紀錄檢查：合格。${commits.length} 個非合併 commit 都有 Skill-Flow-Record。`);
  else {
    lines.push(`流程紀錄檢查：不合格。${commits.length} 個非合併 commit 之中，${missing.length} 個沒有 Skill-Flow-Record。`);
    for (const c of missing) lines.push(`- ${c.sha.slice(0, 8)} ${c.title}`);
  }
  return lines.join('\n');
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** 從 git 讀出 BASE_SHA..HEAD_SHA 的非合併 commit。 */
export function collect(base, head, cwd = process.cwd()) {
  const shas = git(cwd, 'rev-list', '--no-merges', '--reverse', `${base}..${head}`).split('\n').filter(Boolean);
  return shas.map((sha) => ({
    sha,
    title: git(cwd, 'log', '-1', '--format=%s', sha).trim(),
    trailers: git(cwd, 'log', '-1', '--format=%(trailers:only,unfold)', sha),
  }));
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## skill-flow 流程紀錄檢查\n\n${text}\n`);
    } catch {
      // 摘要寫不進去不影響結果
    }
  }
}

/** 全部合格回傳 0；有不合格或檢查自身出錯回傳 1。 */
export function main(env = process.env, { cwd = process.cwd(), log = console.log } = {}) {
  let code = 0;
  try {
    if (!env.BASE_SHA || !env.HEAD_SHA) throw new Error('缺少環境變數 BASE_SHA 或 HEAD_SHA');
    const commits = collect(env.BASE_SHA, env.HEAD_SHA, cwd);
    const missing = findMissing(commits);
    const text = formatReport(commits, missing);
    log(text);
    for (const c of missing) log(`::error::commit ${c.sha.slice(0, 8)} 沒有 Skill-Flow-Record：${c.title}`);
    if (missing.length > 0) code = 1;
    summary(text);
  } catch (err) {
    const text = `流程紀錄檢查：檢查自身出錯。${err?.message ?? err}`;
    log(text);
    log(`::error::${text}`);
    summary(text);
    code = 1;
  }
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
