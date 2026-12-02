// CI 的受保護檔案檢查（#311）。規格是 #298。紀錄格式見 COMMIT-RECORDS.md。
// 輸入：環境變數 BASE_SHA 與 HEAD_SHA（PR 的 base 與 head）。可選 SKILL_FLOW_MAP 指定對照表路徑。
// 行為：逐一檢查 PR 內每個 commit 動到的受保護檔案，要有該 commit 的載入紀錄或放行紀錄。
// 總開關 enforce 只讀對照表。不是 true 時，只回報，結束碼 0。
// 檢查自身出錯：enforce 是 true 或讀不到對照表時結束碼 1，enforce 是 false 時只回報。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyFiles, ownersOf } from './protected-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** CI 接受的放行原因。見 COMMIT-RECORDS.md。 */
export const ACCEPTED_REASONS = ['enforce-off', 'skip-flow'];

/** 解析 `git log --format=%(trailers:only,unfold)` 的輸出。 */
export function parseTrailers(text) {
  const out = { record: null, loaded: new Set(), passes: [] };
  for (const line of String(text ?? '').split('\n')) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'Skill-Flow-Record') out.record = value.trim();
    else if (key === 'Skill-Loaded') {
      for (const s of value.split(',')) if (s.trim()) out.loaded.add(s.trim());
    } else if (key === 'Skill-Flow-Pass') {
      const i = value.indexOf(' ');
      if (i > 0) out.passes.push({ reason: value.slice(0, i), path: value.slice(i + 1).trim() });
    }
  }
  return out;
}

/**
 * commits：[{ sha, files, trailers }]，trailers 是原始 trailer 文字。
 * netFiles：整個 PR 的淨差異檔案。改了又還原的檔案不檢查。
 */
export function evaluate({ commits, netFiles, map }) {
  const net = new Set(netFiles);
  const violations = [];
  const waived = [];
  for (const c of commits) {
    const t = parseTrailers(c.trailers);
    for (const hit of classifyFiles(
      c.files.filter((f) => net.has(f)),
      map,
    )) {
      if (ownersOf(hit).some((o) => t.loaded.has(o))) continue;
      const pass = t.passes.find((p) => p.path === hit.file && ACCEPTED_REASONS.includes(p.reason));
      if (pass) waived.push({ ...hit, sha: c.sha, reason: pass.reason });
      else violations.push({ ...hit, sha: c.sha, hasRecord: t.record !== null });
    }
  }
  return { ok: violations.length === 0, violations, waived };
}

export function formatReport(r) {
  const lines = [];
  if (r.violations.length === 0) lines.push('受保護檔案檢查：通過。');
  else {
    lines.push('受保護檔案檢查：以下檔案沒有載入紀錄也沒有放行紀錄。');
    for (const v of r.violations) {
      const why = v.hasRecord ? `commit 的 Skill-Loaded 沒有 ${ownersOf(v).join(' 或 ')}` : 'commit 沒有 Skill-Flow-Record';
      lines.push(`- ${v.file}（${v.name}，需要 skill：${ownersOf(v).join(' 或 ')}，commit ${v.sha.slice(0, 8)}，${why}）`);
    }
  }
  if (r.waived.length > 0) {
    lines.push('', '被放行的檔案：');
    for (const w of r.waived) lines.push(`- ${w.file}（原因：${w.reason}，commit ${w.sha.slice(0, 8)}）`);
  }
  return lines.join('\n');
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const lines = (s) => s.split('\n').filter(Boolean);

/** 從 git 讀出 PR 範圍內的資料。 */
export function collect(base, head) {
  const shas = lines(git('rev-list', '--no-merges', '--reverse', `${base}..${head}`));
  const commits = shas.map((sha) => ({
    sha,
    files: lines(git('diff-tree', '--root', '-r', '--no-commit-id', '--name-only', sha)),
    trailers: git('log', '-1', '--format=%(trailers:only,unfold)', sha),
  }));
  const netFiles = lines(git('diff', '--name-only', `${base}...${head}`));
  return { commits, netFiles };
}

function annotate(r, enforce) {
  const level = enforce ? 'error' : 'warning';
  for (const v of r.violations) console.log(`::${level}::${v.file} 沒有載入紀錄也沒有放行紀錄（需要 skill：${ownersOf(v).join(' 或 ')}）`);
  for (const w of r.waived) console.log(`::notice::${w.file} 被放行（原因：${w.reason}）`);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## skill-flow 受保護檔案檢查\n\n${text}\n`);
  }
}

export function main(env = process.env) {
  let enforce = true; // 讀到對照表之前保守處理
  try {
    const mapPath = env.SKILL_FLOW_MAP || path.join(here, 'skill-map.json');
    const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    enforce = map.enforce === true;
    if (!env.BASE_SHA || !env.HEAD_SHA) throw new Error('缺少環境變數 BASE_SHA 或 HEAD_SHA');
    const r = evaluate({ ...collect(env.BASE_SHA, env.HEAD_SHA), map });
    let text = formatReport(r);
    if (!r.ok && !enforce) text += '\n\n總開關 enforce 是 false，這次只回報，不讓 PR 失敗。';
    console.log(text);
    annotate(r, enforce);
    summary(text);
    return r.ok || !enforce ? 0 : 1;
  } catch (err) {
    const text = `受保護檔案檢查：檢查自身出錯。${err?.message ?? err}${enforce ? '' : '\n總開關 enforce 是 false，這次只回報，不讓 PR 失敗。'}`;
    console.log(text);
    console.log(`::${enforce ? 'error' : 'warning'}::${text.split('\n')[0]}`);
    try {
      summary(text);
    } catch {
      // 摘要寫不進去不影響結果
    }
    return enforce ? 1 : 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
