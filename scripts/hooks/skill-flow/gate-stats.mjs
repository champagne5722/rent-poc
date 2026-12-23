// 閘門統計指令（#390）：各閘門擋下與放行的次數，依原因代碼、來源、代理類型分組。
// 用法：node scripts/hooks/skill-flow/gate-stats.mjs [--dir <資料夾>]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
// 預設讀主要工作目錄與各 worktree 的 .claude/skill-flow-loads/ 裡的 <session_id>.decisions.jsonl。
// --dir 可重複，加讀其他資料夾（例如封存在 repo 外的資料夾）。資料夾本身與往下三層內的判斷紀錄都會讀。
// 輸出只含閘門、原因代碼、來源、代理類型與次數，不含提示內容與個資。
// 壞掉或格式不符的行略過並計數，指令不中斷，結束碼一律是 0。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultLogDir } from './lib.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';

const ACTIONS = ['block', 'warn', 'allow', 'note'];
const MAX_DEPTH = 3;
const SAFE_MAX = 64;

/** 只留安全字元並限制長度，避免紀錄裡的任意文字進到輸出。 */
const safe = (v) => (typeof v === 'string' && v ? v.replace(/[^A-Za-z0-9_.:-]/g, '?').slice(0, SAFE_MAX) : null);

/** 紀錄的來源：dispatch 紀錄有 source，artifact 紀錄有 role，其餘看有沒有 agent_id。 */
export function sourceOf(r) {
  const s = safe(r.source);
  if (s) return s;
  if (r.role === 'worker' || r.role === 'controller') return r.role;
  if (r.agent_id) return 'subagent';
  return 'unknown';
}

/** 從資料夾往下找 *.decisions.jsonl，最多往下 MAX_DEPTH 層。 */
export function findDecisionFiles(dir, depth = 0, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.decisions.jsonl')) out.push(full);
    else if (e.isDirectory() && depth < MAX_DEPTH && e.name !== 'node_modules') findDecisionFiles(full, depth + 1, out);
  }
  return out;
}

/** 預設要讀的資料夾：目前紀錄資料夾、主要工作目錄的紀錄資料夾、主要工作目錄下每個 worktree 的紀錄資料夾。 */
export function defaultDirs(env = process.env) {
  const dirs = sharedLogDirs(defaultLogDir(env));
  const main = dirs[dirs.length - 1];
  if (path.basename(main) !== 'skill-flow-loads') return dirs;
  const worktrees = path.join(path.dirname(path.dirname(main)), '.claude', 'worktrees');
  try {
    for (const e of fs.readdirSync(worktrees, { withFileTypes: true })) {
      if (e.isDirectory()) dirs.push(path.join(worktrees, e.name, '.claude', 'skill-flow-loads'));
    }
  } catch {
    // 沒有 worktree 資料夾就只讀已有的
  }
  return dirs;
}

const inRange = (ts, since, until) => {
  const day = typeof ts === 'string' ? ts.slice(0, 10) : null;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return !since && !until;
  return (!since || day >= since) && (!until || day <= until);
};

/** 統計。dirs 是要讀的資料夾清單。回傳可直接輸出成 JSON 的物件。 */
export function computeStats(dirs, { since = null, until = null } = {}) {
  const files = new Map();
  for (const d of dirs) {
    for (const f of findDecisionFiles(d)) {
      let key = f;
      try {
        key = fs.realpathSync(f);
      } catch {
        // 讀不到真實路徑就用原路徑
      }
      files.set(key, f);
    }
  }
  const groups = new Map();
  const stats = { files: files.size, unreadable_files: 0, records: 0, skipped_lines: 0, out_of_range: 0, since, until, gates: {}, groups: [] };
  for (const file of files.values()) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      stats.unreadable_files += 1;
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        stats.skipped_lines += 1;
        continue;
      }
      const gate = safe(r?.type);
      const action = r?.action;
      if (!r || typeof r !== 'object' || Array.isArray(r) || !gate || !ACTIONS.includes(action)) {
        stats.skipped_lines += 1;
        continue;
      }
      if ((since || until) && typeof r.ts !== 'string') {
        stats.skipped_lines += 1;
        continue;
      }
      if (!inRange(r.ts, since, until)) {
        stats.out_of_range += 1;
        continue;
      }
      stats.records += 1;
      const g = (stats.gates[gate] ??= { block: 0, warn: 0, allow: 0, note: 0, total: 0 });
      g[action] += 1;
      g.total += 1;
      const reason = safe(r.reason) ?? 'unknown';
      const source = sourceOf(r);
      const agentType = safe(r.agent_type);
      const key = JSON.stringify([gate, reason, source, agentType]);
      const row = groups.get(key) ?? { gate, reason, source, agent_type: agentType, block: 0, warn: 0, allow: 0, note: 0, total: 0, timed: 0, ms_sum: 0, ms_max: 0 };
      row[action] += 1;
      row.total += 1;
      // 執行毫秒數（#1346）：舊紀錄沒有，不算進平均
      if (Number.isFinite(r.ms) && r.ms >= 0) {
        row.timed += 1;
        row.ms_sum += r.ms;
        row.ms_max = Math.max(row.ms_max, r.ms);
      }
      groups.set(key, row);
    }
  }
  for (const g of groups.values()) {
    g.ms_avg = g.timed ? Math.round(g.ms_sum / g.timed) : null;
    delete g.ms_sum;
  }
  stats.groups = [...groups.values()].sort((a, b) => a.gate.localeCompare(b.gate) || b.total - a.total || a.reason.localeCompare(b.reason));
  return stats;
}

/** 文字輸出。block 是擋下，warn 是開關關閉時本會擋下而只記錄，allow 是放行，note 是放行並留註記。 */
export function formatStats(stats) {
  const lines = [
    '[閘門統計] block 擋下、warn 只記錄、allow 放行、note 放行並註記',
    `讀了 ${stats.files} 個紀錄檔，${stats.records} 筆紀錄，略過 ${stats.skipped_lines} 行壞掉或格式不符的行${stats.unreadable_files ? `，${stats.unreadable_files} 個檔案讀不到` : ''}。`,
  ];
  if (stats.since || stats.until) lines.push(`日期範圍：${stats.since ?? '不限'} 到 ${stats.until ?? '不限'}，範圍外 ${stats.out_of_range} 筆。`);
  lines.push('', '各閘門：');
  for (const [gate, g] of Object.entries(stats.gates).sort()) {
    lines.push(`  ${gate}：block ${g.block}、warn ${g.warn}、allow ${g.allow}、note ${g.note}（共 ${g.total}）`);
  }
  lines.push('', '依原因代碼、來源、代理類型：');
  for (const r of stats.groups) {
    lines.push(`  ${r.gate} / ${r.reason} / ${r.source} / ${r.agent_type ?? '-'}：block ${r.block}、warn ${r.warn}、allow ${r.allow}、note ${r.note}${r.timed ? `；平均 ${r.ms_avg} ms、最長 ${r.ms_max} ms（${r.timed} 筆有記時間）` : ''}`);
  }
  return lines.join('\n');
}

/** 解析參數。--dir 可重複。 */
export function parseArgs(argv) {
  const opts = { dirs: [], since: null, until: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--dir' && argv[i + 1]) opts.dirs.push(argv[(i += 1)]);
    else if (a === '--since' && argv[i + 1]) opts.since = argv[(i += 1)];
    else if (a === '--until' && argv[i + 1]) opts.until = argv[(i += 1)];
  }
  return opts;
}

export function main(argv = process.argv.slice(2), env = process.env, out = process.stdout) {
  try {
    const opts = parseArgs(argv);
    const stats = computeStats([...defaultDirs(env), ...opts.dirs], { since: opts.since, until: opts.until });
    out.write(opts.json ? `${JSON.stringify(stats)}\n` : `${formatStats(stats)}\n`);
  } catch (e) {
    out.write(`[閘門統計] 執行失敗：${safe(String(e?.message ?? e)) ?? 'unknown'}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
