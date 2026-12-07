// 專案進度由程式從票算出（#677，規格 #658 S2-01）。
// 用法：node scripts/hooks/skill-flow/progress-sheet.mjs [--date YYYY-MM-DD] [--rows] [--demo-line]
//   預設輸出要寫進試算表的 payload（JSON）。主控只把 payload 的 base 改成最近一次讀到的 revision，再送出 update。
//   --rows 輸出算出的兩個分頁的列與摘要值，方便人看。
//   --demo-line 輸出儀表板頁面上「示範站停在 … 的版本」那一行（#679，S2-03）。時間是 demo 分支最新提交的時間（台北時間）。
// 規則照 docs/agents/pm-dashboard.md 的定義。功能清單在 docs/agents/feature-list.json。
// 限制：程式讀不到試算表本身，用寫入的紀錄比對。有人直接在試算表上改時，程式查不到。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GithubUnavailable, REPO as GH_REPO, ghText, git } from './gh-lib.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, defaultLogDir } from './lib.mjs';

export const FEATURE_LIST = 'docs/agents/feature-list.json';
export const REPO = GH_REPO;
export const SHEET_TOOL = /^mcp__([0-9a-f-]{36}|Claude_Docs)__update$/; // Claude Docs 連接器有編號式與固定名稱兩種工具名
// 專案進度的查詢跑在 Stop hook（逾時 30 秒），一次查全部規格票，所以比預設逾時多等一倍。
const GH_TIMEOUT_MS = 8000;
const PROGRESS = ['方向已定', '規格中', '已拆票', '實作中', '已完成'];
const WRITES_FILE = 'progress-writes.jsonl';

/** 讀並檢查功能清單。格式錯誤時丟錯，訊息寫出哪一列。 */
export function parseFeatureList(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list?.features)) throw new Error('功能清單沒有 features 陣列');
  for (const f of list.features) {
    for (const k of ['id', 'goal', 'name', 'phase', 'note']) if (typeof f[k] !== 'string') throw new Error(`功能 ${f.id ?? '?'} 缺欄位 ${k}`);
    if (!Array.isArray(f.specs)) throw new Error(`功能 ${f.id} 缺 specs 陣列`);
    for (const s of f.specs) {
      if (typeof s.name !== 'string') throw new Error(`功能 ${f.id} 有規格沒有名稱`);
      if (s.issue === null || s.issue === undefined) {
        if (!PROGRESS.includes(s.legacyProgress)) throw new Error(`功能 ${f.id} 的規格「${s.name}」沒有 GitHub 票，必須寫 legacyProgress`);
      } else if (!Number.isInteger(s.issue)) throw new Error(`功能 ${f.id} 的規格「${s.name}」票號不是整數`);
    }
  }
  return list;
}

/**
 * 一份規格的進度。facts 是 { state, total, closed, direction }：票的狀態、子票總數與已關數、是不是只有方向（地圖上的方向票）。
 * 方向票（direction）永遠是「方向已定」。規則 1：規格票 CLOSED 而且子票全關才是「已完成」。沒有 GitHub 票的列照清單的 legacyProgress（規則 2）。
 */
export function specProgress(facts, spec) {
  if (spec.issue === null || spec.issue === undefined) return spec.legacyProgress;
  if (!facts) throw new Error(`沒有票 #${spec.issue} 的資料`);
  if (facts.direction) return '方向已定';
  if (facts.state === 'CLOSED' && facts.closed === facts.total) return '已完成';
  if (facts.total > 0) return facts.closed > 0 ? '實作中' : '已拆票';
  return '規格中';
}

/** 功能的狀態，五條規則照進度表說明文件。 */
export function featureStatus(feature, progresses) {
  if (feature.deferred) return 'Backlog';
  if (progresses.length === 0 || progresses.every((p) => p === '方向已定')) return 'Backlog';
  if (progresses.every((p) => p === '已完成')) return 'Done';
  if (progresses.some((p) => p === '實作中' || p === '已完成')) return 'In progress';
  return 'To do';
}

const issueUrl = (n) => `https://github.com/${REPO}/issues/${n}`;

/** 算出兩個分頁的列。date 寫進「最後更新日」。 */
export function computeSheetRows(list, factsByIssue, date) {
  const features = [];
  const specs = [];
  for (const f of list.features) {
    const progresses = [];
    for (const s of f.specs) {
      const facts = s.issue == null ? null : factsByIssue[s.issue];
      const progress = specProgress(facts, s);
      progresses.push(progress);
      specs.push([f.id, s.name, s.issue == null ? null : issueUrl(s.issue), s.issue == null ? null : facts.closed, s.issue == null ? null : facts.total, progress, s.flag ?? null]);
    }
    features.push([f.id, f.goal, f.name, f.phase, featureStatus(f, progresses), f.note, date]);
  }
  return { features, specs };
}

// 每個分頁至少寫這麼多列。列數比上次少時，多出的舊列由 null 清掉（寫 null 會清空格子）。
export const MIN_ROWS = 60;
const COLS = 7;

const padRows = (rows) => [...rows, ...Array.from({ length: Math.max(0, MIN_ROWS - rows.length) }, () => Array(COLS).fill(null))];

/**
 * 要送給 Claude Docs 連接器 update 的 payload（Claude Sheets 的 applyEdits）。只有 kind、base、edits 三個鍵。
 * base 由主控填最近一次讀到的 revision。H 欄「查證依據」不寫。日期是字串，空格是 null。
 */
export function buildPayload(rows) {
  return {
    kind: 'applyEdits',
    base: null,
    edits: [
      { kind: 'writeCells', sheet: '功能', topLeft: 'A2', rows: padRows(rows.features) },
      { kind: 'writeCells', sheet: '規格', topLeft: 'A2', rows: padRows(rows.specs) },
    ],
  };
}

const isBlankRow = (r) => !Array.isArray(r) || r.every((c) => c === null);

/** 去掉尾端全空的列。中間的空白列保留，因為它會讓下面的資料錯位。 */
const trimTrailingBlank = (rows) => {
  let end = rows.length;
  while (end > 0 && isBlankRow(rows[end - 1])) end--;
  return rows.slice(0, end);
};

/** 算摘要值用的列：「功能」分頁的最後更新日（G 欄）改成 null，再去掉尾端全空的列。 */
const normalizeRows = (edit) => {
  const dateless = (edit.rows ?? []).map((r) => (edit.sheet === '功能' && Array.isArray(r) ? r.map((c, i) => (i === 6 ? null : c)) : r));
  return trimTrailingBlank(dateless);
};

/**
 * 摘要值：只取 writeCells 的 rows，不含 base。「功能」分頁的最後更新日（G 欄）不算，日期一變摘要值不跟著變。
 * 尾端的空白填充列不算。主控把 payload 抄進 update 時，可能少抄或多抄幾列 null，資料列相同就算同一份內容。
 * 寫進試算表的 payload 與指令算出的 payload 用同一個算法。
 */
export function digestPayload(payload) {
  const edits = (payload?.edits ?? []).filter((e) => e?.kind === 'writeCells').map((e) => ({ sheet: e.sheet, topLeft: e.topLeft, rows: normalizeRows(e) }));
  return crypto.createHash('sha256').update(JSON.stringify(edits)).digest('hex');
}

/** 從工具事件取出寫進進度表的 payload。只認 Claude Docs 的 update，而且 payload.kind 是 applyEdits。 */
export function sheetPayloadOf(event) {
  if (typeof event?.tool_name !== 'string' || !SHEET_TOOL.test(event.tool_name)) return null;
  let p = event.tool_input?.payload;
  if (typeof p === 'string') {
    try {
      p = JSON.parse(p);
    } catch {
      return null;
    }
  }
  return p && typeof p === 'object' && p.kind === 'applyEdits' ? p : null;
}

/** 寫入紀錄：放在紀錄資料夾，所有對話共用。只記摘要值與時間。 */
export function recordWrite(logDir, digest, event = null) {
  appendRecord(path.join(logDir, WRITES_FILE), { ...baseRecord('progress-write', event), digest });
}

/** 一個紀錄夾裡最近一次寫入。沒有時回傳 null。 */
function lastWriteIn(logDir) {
  try {
    const lines = fs.readFileSync(path.join(logDir, WRITES_FILE), 'utf8').trim().split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const r = JSON.parse(lines[i]);
        if (typeof r?.digest === 'string') return r;
      } catch {
        // 壞行略過
      }
    }
  } catch {
    // 沒有檔案
  }
  return null;
}

/**
 * 最近一次寫入。沒有時回傳 null。
 * hook 以執行當下的 git 根目錄為根，所以主目錄與每個 worktree 各有一份寫入紀錄。
 * 讀全部共用的紀錄夾（sharedLogDirs），取時間最新的一筆。
 * 不依 session_id 篩選：進度表只有一份，任何對話的寫入都算最近一次寫入。
 * 已知限制：摘要值不算尾端空白列，所以資料列比上次少、主控又沒送足填充列時，試算表會殘留舊列，檢查查不到。
 */
export function readLastWrite(logDir) {
  let latest = null;
  for (const dir of sharedLogDirs(logDir)) {
    const r = lastWriteIn(dir);
    if (r && (!latest || String(r.ts ?? '') > String(latest.ts ?? ''))) latest = r;
  }
  return latest;
}

const isDirection = (i) => {
  const names = (i.labels?.nodes ?? []).map((l) => l.name);
  if (names.some((n) => /wayfinder/i.test(n))) return true;
  const specLike = names.includes('ready-for-agent') || /^spec/i.test(i.title ?? '');
  return (i.subIssuesSummary?.total ?? 0) === 0 && !specLike;
};

/** 預設的票查詢：一次 GraphQL 查全部規格票。查不到一律丟 GithubUnavailable。回傳 { 票號: facts }。 */
export async function ghFetchFacts(numbers, { cwd, env = process.env } = {}) {
  if (numbers.length === 0) return {};
  const [owner, name] = REPO.split('/');
  const fields = 'state subIssuesSummary{total completed} title labels(first:30){nodes{name}}';
  const query = `query{repository(owner:"${owner}",name:"${name}"){${numbers.map((n) => `i${n}:issue(number:${n}){${fields}}`).join(' ')}}}`;
  const stdout = ghText(['api', 'graphql', '-f', `query=${query}`], { cwd, env, timeoutMs: GH_TIMEOUT_MS });
  try {
    const repo = JSON.parse(stdout).data.repository;
    const out = {};
    for (const n of numbers) {
      const i = repo[`i${n}`];
      if (!i) throw new Error(`沒有票 #${n}`);
      out[n] = {
        state: i.state,
        total: i.subIssuesSummary?.total ?? 0,
        closed: i.subIssuesSummary?.completed ?? 0,
        // 方向票：標籤含 wayfinder（地圖與決策票），或沒有子票、不是規格（標籤沒有 ready-for-agent，標題不以 Spec 開頭）。它們還沒有規格。
        direction: isDirection(i),
      };
    }
    return out;
  } catch {
    throw new GithubUnavailable('gh 輸出不是預期的 JSON');
  }
}

export const readFeatureList = ({ cwd = process.cwd() } = {}) => {
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  const base = root.status === 0 ? root.stdout.trim() : cwd;
  return parseFeatureList(fs.readFileSync(path.join(base, FEATURE_LIST), 'utf8'));
};

/** 現在該有的 payload 與摘要值。 */
export async function currentPayload({ readList = readFeatureList, fetchFacts = ghFetchFacts, cwd, date = new Date().toISOString().slice(0, 10) } = {}) {
  const list = readList({ cwd });
  const numbers = [...new Set(list.features.flatMap((f) => f.specs.map((s) => s.issue)).filter((n) => Number.isInteger(n)))];
  const facts = await fetchFacts(numbers, { cwd });
  const rows = computeSheetRows(list, facts, date);
  const payload = buildPayload(rows);
  return { rows, payload, digest: digestPayload(payload) };
}

/** 比對最近一次寫入與現在該有的內容。state：ok、no-write、stale、unavailable。其他錯誤照丟。 */
export async function compareProgress({ readList, fetchFacts, logDir, cwd } = {}) {
  let current;
  try {
    current = await currentPayload({ readList, fetchFacts, cwd });
  } catch (e) {
    if (e instanceof GithubUnavailable) return { state: 'unavailable' };
    throw e;
  }
  const last = readLastWrite(logDir);
  if (!last) return { state: 'no-write', current: current.digest };
  return { state: last.digest === current.digest ? 'ok' : 'stale', current: current.digest, last: last.digest };
}

/** 儀表板那一行固定文字。time 是 ISO 時間字串，換算成台北時間（UTC+8）。 */
export function demoLine(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`demo 分支的提交時間格式錯誤：${iso}`);
  const t = new Date(ms + 8 * 3600 * 1000).toISOString();
  return `示範站停在 ${t.slice(0, 10)} ${t.slice(11, 16)} 的版本`;
}

/** 預設查詢：demo 分支最新提交的時間。查不到丟 GithubUnavailable。 */
export function ghFetchDemoTime({ cwd, env = process.env } = {}) {
  return ghText(['api', `repos/${REPO}/commits/demo`, '--jq', '.commit.committer.date'], { cwd, env, timeoutMs: GH_TIMEOUT_MS }).trim();
}

async function cli(argv) {
  if (argv.includes('--demo-line')) {
    process.stdout.write(`${demoLine(ghFetchDemoTime())}\n`);
    return;
  }
  const get = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
  const { rows, payload, digest } = await currentPayload({ date: get('--date') });
  if (argv.includes('--rows')) {
    process.stdout.write(`${JSON.stringify({ digest, ...rows }, null, 1)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    process.stderr.write(`摘要值：${digest}\n把 payload 的 base 改成最近一次讀到的 revision，用 Claude Docs 連接器的 update 送出。程式會在送出後記下摘要值與時間。\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  });
}
export { defaultLogDir };
