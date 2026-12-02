// [skip-flow] 使用次數統計（#312）。回顧時用，判斷緊急出口是否被濫用。
// 用法：node scripts/hooks/skill-flow/skip-flow-stats.mjs [--dir <紀錄資料夾>] [--git <範圍>] [--since YYYY-MM-DD] [--json]
// 來源一：本機紀錄資料夾的 <session_id>.skip-flow.jsonl（授權次數、實際使用次數、各閘門次數）。
// 來源二：--git 指定範圍時，統計 commit 上 `Skill-Flow-Pass: skip-flow <路徑>` 的行數（見 COMMIT-RECORDS.md）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultLogDir } from './lib.mjs';

/** 統計一個紀錄資料夾。since 是 ISO 日期字串，早於它的紀錄不算。 */
export function statsFromLogs(logDir, { since = null } = {}) {
  const out = { grants: 0, used: 0, unused: 0, byGate: {}, byDay: {}, sessions: 0 };
  let files = [];
  try {
    files = fs.readdirSync(logDir).filter((f) => f.endsWith('.skip-flow.jsonl'));
  } catch {
    return out;
  }
  for (const f of files) {
    const records = fs
      .readFileSync(path.join(logDir, f), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((r) => r && (!since || String(r.ts) >= since));
    const grants = records.filter((r) => r.type === 'skip-flow-grant');
    if (grants.length === 0) continue;
    out.sessions += 1;
    const usedIds = new Set();
    for (const r of records) {
      if (r.type !== 'skip-flow-use' || usedIds.has(r.grant_id)) continue;
      usedIds.add(r.grant_id);
      out.used += 1;
      out.byGate[r.gate] = (out.byGate[r.gate] ?? 0) + 1;
    }
    for (const g of grants) {
      out.grants += 1;
      const day = String(g.ts).slice(0, 10);
      out.byDay[day] = (out.byDay[day] ?? 0) + 1;
    }
  }
  out.unused = out.grants - out.used;
  return out;
}

/** 統計 git 範圍內 commit 上的 skip-flow 放行行。 */
export function statsFromGit(range, { cwd = process.cwd() } = {}) {
  const text = execFileSync('git', ['log', '--format=%H%n%(trailers:key=Skill-Flow-Pass,valueonly,unfold)', range], { cwd, encoding: 'utf8' });
  const commits = new Set();
  const files = [];
  let sha = null;
  for (const line of text.split('\n')) {
    if (/^[0-9a-f]{40}$/.test(line)) sha = line;
    else if (line.startsWith('skip-flow ')) {
      commits.add(sha);
      files.push(line.slice('skip-flow '.length));
    }
  }
  return { commits: commits.size, files };
}

export function format(logStats, gitStats) {
  const lines = [
    '[skip-flow] 使用次數',
    `本機紀錄：授權 ${logStats.grants} 次，實際放行 ${logStats.used} 次，未使用 ${logStats.unused} 次（${logStats.sessions} 個對話）。`,
  ];
  for (const [gate, n] of Object.entries(logStats.byGate).sort()) lines.push(`  閘門 ${gate}：${n} 次`);
  for (const [day, n] of Object.entries(logStats.byDay).sort()) lines.push(`  ${day}：授權 ${n} 次`);
  if (gitStats) lines.push(`git 紀錄：${gitStats.commits} 個 commit 帶 skip-flow 放行，共 ${gitStats.files.length} 個檔案。`);
  return lines.join('\n');
}

export function main(argv = process.argv.slice(2), env = process.env, out = process.stdout) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const logStats = statsFromLogs(arg('--dir') || defaultLogDir(env), { since: arg('--since') });
  const range = arg('--git');
  const gitStats = range ? statsFromGit(range) : null;
  out.write(argv.includes('--json') ? `${JSON.stringify({ logs: logStats, git: gitStats })}\n` : `${format(logStats, gitStats)}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
