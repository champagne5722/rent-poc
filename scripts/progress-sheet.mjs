// 專案進度由程式從票算出（#677）。
// 用法：node scripts/progress-sheet.mjs [--date YYYY-MM-DD] [--rows] [--demo-line]
//   預設輸出要寫進試算表的 payload（JSON）。只把 payload 的 base 改成最近一次讀到的 revision，再送出 update。
//   --rows 輸出算出的兩個分頁的列，方便人看。
//   --demo-line 輸出儀表板頁面上「示範站停在 … 的版本」那一行（#679）。時間是 demo 分支最新提交的時間（台北時間）。
// 規則照 docs/agents/pm-dashboard.md 的定義。功能清單在 docs/agents/feature-list.json。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FEATURE_LIST = 'docs/agents/feature-list.json';
export const REPO = 'champagne5722/rent-poc';
const PROGRESS = ['方向已定', '規格中', '已拆票', '實作中', '已完成'];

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
 * base 填最近一次讀到的 revision。H 欄「查證依據」不寫。日期是字串，空格是 null。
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

const isDirection = (i) => {
  const names = (i.labels?.nodes ?? []).map((l) => l.name);
  if (names.some((n) => /wayfinder/i.test(n))) return true;
  const specLike = names.includes('ready-for-agent') || /^spec/i.test(i.title ?? '');
  return (i.subIssuesSummary?.total ?? 0) === 0 && !specLike;
};

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', timeout: 30000 });

/** 一次 GraphQL 查全部規格票。回傳 { 票號: facts }。查不到就丟錯。 */
function fetchFacts(numbers) {
  if (numbers.length === 0) return {};
  const [owner, name] = REPO.split('/');
  const fields = 'state subIssuesSummary{total completed} title labels(first:30){nodes{name}}';
  const query = `query{repository(owner:"${owner}",name:"${name}"){${numbers.map((n) => `i${n}:issue(number:${n}){${fields}}`).join(' ')}}}`;
  const repo = JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`])).data.repository;
  return Object.fromEntries(numbers.map((n) => [n, issueFacts(repo[`i${n}`])]));
}

/** 票的查詢結果轉成 specProgress 要的資料。方向票：標籤含 wayfinder，或沒有子票、不是規格（標籤沒有 ready-for-agent，標題不以 Spec 開頭）。 */
export const issueFacts = (i) => ({
  state: i.state,
  total: i.subIssuesSummary?.total ?? 0,
  closed: i.subIssuesSummary?.completed ?? 0,
  direction: isDirection(i),
});

/** 儀表板那一行固定文字。time 是 ISO 時間字串，換算成台北時間（UTC+8）。 */
export function demoLine(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`demo 分支的提交時間格式錯誤：${iso}`);
  const t = new Date(ms + 8 * 3600 * 1000).toISOString();
  return `示範站停在 ${t.slice(0, 10)} ${t.slice(11, 16)} 的版本`;
}

function cli(argv) {
  if (argv.includes('--demo-line')) {
    process.stdout.write(`${demoLine(gh(['api', `repos/${REPO}/commits/demo`, '--jq', '.commit.committer.date']).trim())}\n`);
    return;
  }
  const date = argv.includes('--date') ? argv[argv.indexOf('--date') + 1] : new Date().toISOString().slice(0, 10);
  const list = parseFeatureList(fs.readFileSync(path.join(ROOT, FEATURE_LIST), 'utf8'));
  const numbers = [...new Set(list.features.flatMap((f) => f.specs.map((s) => s.issue)).filter(Number.isInteger))];
  const rows = computeSheetRows(list, fetchFacts(numbers), date);
  process.stdout.write(argv.includes('--rows') ? `${JSON.stringify(rows, null, 1)}\n` : `${JSON.stringify(buildPayload(rows))}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli(process.argv.slice(2));
