// S2-07：決定查核的報告與擋下的條件（#685，規格 #658 第二段）。
// 規格，以及要請使用者確認定案的設計圖，交給使用者之前必須有不過期的查核報告與處理結果。
// 查核報告是票上以「【決定查核】」開頭的留言。格式見 docs/agents/workflow.md「決定查核怎麼做」。
//
// 摘要值（digest）：把文字去掉狀態標記、每行去頭尾空白、略過空行之後，取 SHA-256 的前 12 碼。
//   產出的摘要值：規格取本文。設計圖取來源檔（.html、.svg、.drawio、.excalidraw、.mmd）的內容。
//   `options-` 開頭的選項圖不算。
//   報告的摘要值：報告原樣（從「## 漏了」起）。專用子代理回報時，completion-gate 記一筆活動 audit-report。
//   報告的來源有兩個，依序找（#658）。
//     第一個是事件的 last_assistant_message。
//     沒有時，子代理是用交接工具回報的。
//     這時讀 agent_transcript_path 的逐字稿。
//     取逐字稿裡最後一個交接呼叫的 input.message。
//
// 這道檢查在四個時間點判斷，都是同一個 evaluate：
//   1. 送出留言前（PreToolUse Bash）：
//      a. 【決定查核】留言：報告原樣算出的摘要值必須是子代理回報時記下的值，處理結果必須每一條一列、寫出修正之後的摘要值。
//      b. 【定案】留言的圖的答案是「畫」：那張票必須有不過期的查核報告。
//      c. 建規格的子票（`gh issue create`，本文有 `## Parent` 指到規格）：規格必須有不過期的查核報告。
//   2. 提交前（git commit）：這次提交新增的圖冊目錄列，依據的票必須有不過期的查核報告。
//   3. 結束回合（Stop）：這個對話派過畫圖的工人，草案資料夾裡定案圖的草案（不含 `options-` 開頭的選項圖）必須有不過期的查核報告。
// 限制：主控用別的方式建子票（`gh api` 的 sub_issues）、改本文之後在別的對話查核，程式看不到。報告的摘要值只在同一個對話查得到。
// 不依賴 Claude Code。GitHub 查詢、檔案讀取與圖冊目錄的讀取都可注入，測試不連線。查不到 GitHub 時放行並留紀錄。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commitOps, findAnswer, ghFetchComments, gitReadAtlas, parseAtlasDirectory, parseCommentTarget, pendingBodyText, answerOf, repoRoot } from './atlas-checks.mjs';
import { GithubUnavailable, git } from './gh-lib.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperationsOrWhole } from './command-ops.mjs';
import { detectIssueCreate } from './artifact-gate-lib.mjs';
import { DEFAULT_REPO, fetchIssueWithGh, isSpecIssue } from './completion-checks.mjs';
import { parseAuditReport } from './decision-audit-report.mjs';
import { collectTickets } from './diagram-draft-checks.mjs';
import { capMessage, HANDBACK_TOOL } from './lib.mjs';

export const CHECK_ID = 'S2-07';
export const AUDIT_MARK = '【決定查核】';
export const WRONG_AUDIT_MARK = '【查核】';
export const AUDITOR_TYPE = 'decision-auditor';
const DIGEST_LEN = 12;
const SOURCE_EXTS = ['.html', '.svg', '.drawio', '.excalidraw', '.mmd'];
export const DRAFT_DIR = (n) => `docs/diagrams/drafts/${n}`;
export const DECIDED_DIR = (n) => `docs/diagrams/decided/${n}`;
const EXPLAIN = '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。補上之後必須整個指令重做。';

// ---------- 摘要值 ----------

const normalize = (text) =>
  String(text)
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim().replace(/[ \t]+/g, ' '))
    .filter(Boolean)
    .join('\n');
export const digestOf = (text) => createHash('sha256').update(normalize(text)).digest('hex').slice(0, DIGEST_LEN);

// 狀態標記：【草案】【定案】、（草案）（定案）、「狀態：草案」，以及整行或整個元素只有「草案」或「定案」。「草案」改成「定案」不讓報告過期。
const STATUS_MARKS = [/[【（(\[](?:草案|定案)[】）)\]]/g, /狀態\s*[:：]\s*(?:草案|定案)/g, /^\s*(?:草案|定案)\s*$/gm, />\s*(?:草案|定案)\s*</g];
export const stripStatus = (text) => STATUS_MARKS.reduce((t, re) => t.replace(re, (m) => (m.startsWith('>') ? '><' : '')), String(text));
/** 產出（規格本文或設計圖來源檔）的摘要值。 */
export const outputDigest = (text) => digestOf(stripStatus(text));

/** 報告原樣：從「## 漏了」那一行起。程式碼框線略過。找不到回傳 null。 */
export function reportText(text) {
  const s = String(text).replace(/\r/g, '');
  const at = s.search(/^## 漏了\s*$/m);
  if (at < 0) return null;
  return s
    .slice(at)
    .split('\n')
    .filter((l) => !/^\s*```(?:report)?\s*$/.test(l))
    .join('\n')
    .trim();
}
/** 報告的摘要值。找不到報告時回傳 null。 */
export function reportDigest(text) {
  const r = reportText(text);
  return r === null ? null : digestOf(r);
}

// ---------- 留言的格式 ----------

const ROW = /^\s*[-*]\s*(漏了|多了|不符)-(\d+)\s*[：:]\s*(已修|我認為不是問題)\s*[，,：:]?\s*(.*)$/;
const FIXED = /^[\s>*-]*修正之後的摘要值\s*[：:]\s*([0-9a-f]{12})\b/m;

/**
 * 解析查核留言。回傳 { target: { kind, number }|null, digest, report, reportDigest, items, rows, fixed, errors }。
 * errors 是格式上的問題（缺哪一項）。errors 空代表格式完整：有對象與摘要值、報告原樣、每一條都有一列處理結果、有修正之後的摘要值。
 */
export function parseAuditComment(body) {
  const text = String(body).replace(/\r/g, '');
  const errors = [];
  const head = text.match(/^查的對象\s*[：:]\s*(規格|設計圖)\s*#(\d+)\s*$/m);
  const digest = text.match(/^摘要值\s*[：:]\s*([0-9a-f]{12})\s*$/m)?.[1] ?? null;
  if (!head) errors.push('缺少「查的對象：規格 #<票號>」或「查的對象：設計圖 #<票號>」那一行');
  if (!digest) errors.push('缺少「摘要值：<12 碼>」那一行');
  const reportAt = text.search(/^##\s*查核報告/m);
  const handleAt = text.search(/^##\s*處理結果\s*$/m);
  let report = null;
  if (reportAt < 0 || handleAt < 0 || handleAt < reportAt) errors.push('缺少「## 查核報告（原樣）」或「## 處理結果」標題，或順序顛倒');
  else report = reportText(text.slice(reportAt, handleAt));
  const handling = handleAt >= 0 ? text.slice(handleAt) : '';
  let items = [];
  if (report !== null) {
    const parsed = parseAuditReport(report);
    items = parsed.items;
    for (const e of parsed.errors) errors.push(`報告原樣：${e}`);
  } else if (reportAt >= 0 && handleAt > reportAt) errors.push('報告原樣裡找不到「## 漏了」');
  const rows = new Map();
  for (const line of handling.split('\n')) {
    const m = line.match(ROW);
    if (!m) continue;
    const id = `${m[1]}-${m[2]}`;
    const rest = m[4].trim();
    if (m[3] === '已修') {
      const b = rest.match(/改前\s*[：:]\s*(.+?)\s*[，,；;]\s*改後\s*[：:]\s*(.+)$/);
      rows.set(id, { kind: 'fixed', valid: Boolean(b && b[1].trim() && b[2].trim()) });
    } else {
      const r = rest.match(/理由\s*[：:]\s*(.+)$/);
      rows.set(id, { kind: 'not-a-problem', valid: Boolean(r && r[1].trim()) });
    }
  }
  for (const it of items) {
    const row = rows.get(it.id);
    if (!row) errors.push(`處理結果少一列：${it.id}`);
    else if (!row.valid) errors.push(`處理結果的 ${it.id} 不完整：「已修」要寫「改前：…，改後：…」，「我認為不是問題」要寫「理由：…」`);
  }
  const fixed = handling.match(FIXED)?.[1] ?? null;
  if (handleAt >= 0 && !fixed) errors.push('處理結果缺少「修正之後的摘要值：<12 碼>」那一行');
  return {
    target: head ? { kind: head[1] === '規格' ? 'spec' : 'diagram', number: Number(head[2]) } : null,
    digest,
    report,
    reportDigest: report === null ? null : digestOf(report),
    items,
    rows,
    fixed,
    errors,
  };
}

const isAuditComment = (c) => typeof c?.body === 'string' && c.body.trimStart().startsWith(AUDIT_MARK);

/** 這張票上的查核留言，哪些對現在的產出不過期。回傳 { found, valid, fresh }。 */
export function auditStatus(comments, kind, number, current) {
  const parsed = (comments ?? []).filter(isAuditComment).map((c) => parseAuditComment(c.body)).filter((p) => p.target && p.target.kind === kind && p.target.number === number);
  const valid = parsed.filter((p) => p.errors.length === 0);
  const fresh = typeof current === 'string' ? valid.filter((p) => p.digest === current || p.fixed === current) : [];
  return { found: parsed.length, valid: valid.length, fresh: fresh.length };
}

// ---------- 讀產出 ----------

const sourceFilesIn = (names) => names.filter((n) => !n.startsWith('options-') && SOURCE_EXTS.includes(path.extname(n).toLowerCase())).sort();

function defaultFs(cwd) {
  const root = repoRoot(cwd);
  return {
    list: (rel) => {
      try {
        return fs.readdirSync(path.join(root, rel));
      } catch {
        return [];
      }
    },
    read: (rel) => {
      try {
        return fs.readFileSync(path.join(root, rel), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

/** 設計圖草案或定案資料夾的來源檔。回傳 { dir, files: [名稱] }，找不到回傳 null。草案優先，其次定案。選項圖不算。 */
function draftFolder(n, io) {
  for (const dir of [DRAFT_DIR(n), DECIDED_DIR(n)]) {
    const files = sourceFilesIn(io.list(dir));
    if (files.length > 0) return { dir, files };
  }
  return null;
}

/** 設計圖的摘要值：資料夾裡來源檔內容依檔名排序後相接。 */
function folderDigest(folder, io) {
  const contents = folder.files.map((f) => io.read(`${folder.dir}/${f}`));
  return contents.some((c) => c === null) ? null : outputDigest(contents.join('\n'));
}

/** 圖冊目錄一列的來源檔摘要值。來源檔欄是不含副檔名的路徑。 */
function stemDigest(stem, io) {
  const contents = SOURCE_EXTS.map((e) => io.read(`${stem}${e}`)).filter((c) => c !== null);
  return contents.length === 0 ? null : outputDigest(contents.join('\n'));
}

// ---------- 訊息 ----------

const HOW = [
  '補法：',
  '1. 用 `node scripts/hooks/skill-flow/decision-audit-input.mjs spec <規格票號>`（設計圖用 `diagram <圖的路徑>`）組出輸入，交給 decision-auditor 子代理查。',
  '2. 在票上送一則以「【決定查核】」開頭的留言：第一部分「查的對象：規格 #<票號>」與「摘要值：<產出現在的摘要值>」，第二部分「## 查核報告（原樣）」貼報告原樣，第三部分「## 處理結果」每一條一列，最後寫「修正之後的摘要值：<值>」。',
  '3. 產出在查核之後改過，必須重查。',
];
const missing = (head, what, extra = []) => capMessage([[`${head}${what}`, ...extra, ...HOW].join('\n')]);

// ---------- 判斷 ----------

const commentOps = (event, classify) => {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  return findOperationsOrWhole(command, classify, { cwd });
};
const classifyComment = (t) => (detectCheckpoint(t) === 'comment' ? 'comment' : null);
const classifyCreate = (t) => (detectIssueCreate(t) ? 'create' : null);

const PARENT = /^##\s*Parent\s*\n+\s*(?:[\w.-]+\/[\w.-]+)?#(\d+)/m;

/**
 * 建 S2-07。deps 都可以注入：
 * checkRecorded：預設 true。試跑沒有子代理回報的紀錄，傳 false 略過「報告原樣算出的值」那一項。
 * fetchComments(n, { cwd })：票的留言陣列。fetchIssue(n)：{ number, body, labels }，查不到丟 GithubUnavailable 或回傳 null。
 * makeFs(cwd)：{ list(相對路徑), read(相對路徑) }，讀 repo 的檔案。readAtlas、readHeadAtlas：提交時的圖冊目錄與 HEAD 的圖冊目錄。
 */
export function createAuditCheck({ checkRecorded = true, fetchComments = ghFetchComments, fetchIssue = defaultFetchIssue, makeFs = defaultFs, readAtlas = gitReadAtlas, readHeadAtlas = gitReadHeadAtlas } = {}) {
  const memo = new Map();
  const comments = async (n, opts) => {
    if (!memo.has(n)) memo.set(n, Promise.resolve().then(() => fetchComments(n, opts)));
    return memo.get(n);
  };
  const recordedDigests = (ctx) => ctx.records().filter((r) => r?.type === 'activity' && r.kind === 'audit-report' && typeof r.digest === 'string').map((r) => r.digest);

  // 1a. 【決定查核】留言的格式與報告原樣
  const judgeAuditComment = (body, ctx, head) => {
    const p = parseAuditComment(body);
    if (p.errors.length > 0) {
      return { violation: true, reason: p.errors.some((e) => e.startsWith('處理結果少一列') || e.includes('不完整')) ? 'audit-row-missing' : p.errors.some((e) => e.includes('修正之後的摘要值')) ? 'audit-no-fixed-digest' : 'audit-comment-format', message: missing(head, `查核留言的格式不完整。\n缺少：${p.errors.join('；')}。`) };
    }
    const recorded = recordedDigests(ctx);
    if (checkRecorded && !recorded.includes(p.reportDigest)) {
      return {
        violation: true,
        reason: recorded.length === 0 ? 'audit-report-not-recorded' : 'audit-report-altered',
        message: missing(head, '留言裡的報告原樣，算出的摘要值不是 decision-auditor 回報時記下的值。', [`缺少：與子代理回報完全一樣的報告（留言算出 ${p.reportDigest}，這個對話記下 ${recorded.length === 0 ? '0 筆回報' : recorded.join('、')}）。刪掉或改寫任何一條都會不一樣。`]),
      };
    }
    return { violation: false, reason: 'audit-comment-ok' };
  };

  // 要求 spec 或設計圖有不過期的報告
  const requireAudit = async ({ kind, number, current, head, label, cwd }) => {
    if (current === null) return { violation: false, reason: 'output-not-found' };
    const cs = await comments(number, { cwd });
    const s = auditStatus(cs, kind, number, current);
    if (s.fresh > 0) return { violation: false, reason: 'audit-fresh' };
    if (s.valid > 0) return { violation: true, reason: 'audit-stale', message: missing(head, `${label}的查核報告過期。`, [`缺少：對現在的產出做的查核（產出現在的摘要值 ${current}，報告與處理結果寫的值都不是它）。`]) };
    if (s.found > 0) return { violation: true, reason: 'audit-unhandled', message: missing(head, `${label}有查核留言，但格式或處理結果不完整。`, ['缺少：每一條一列的處理結果與修正之後的摘要值。']) };
    return { violation: true, reason: 'no-audit', message: missing(head, `${label}沒有查核報告。`, ['缺少：以「【決定查核】」開頭的留言。']) };
  };

  // 設計圖的決策票：草案或定案資料夾有來源檔，或定案留言答「畫」（#732）
  const isDiagramTicket = async (n, io, cwd) => {
    if (draftFolder(n, io)) return true;
    const a = answerOf(await comments(n, { cwd })).answer;
    return a === 'draw-atlas' || a === 'draw-no-atlas';
  };

  const judgeComments = async (event, ctx) => {
    const cwd = event.cwd || process.cwd();
    const io = makeFs(cwd);
    let last = { violation: false, reason: 'not-applicable' };
    for (const op of commentOps(event, classifyComment)) {
      const body = pendingBodyText(op);
      // 1d. 設計圖的決策票上，以「【查核】」開頭的留言（#732）：S2-07 只認「【決定查核】」，改用它
      if (/(?:^|\n)\s*【查核】/.test(body)) {
        const n = parseCommentTarget(op.text);
        if (Number.isInteger(n) && (await isDiagramTicket(n, io, cwd))) {
          return {
            violation: true,
            reason: 'audit-wrong-mark',
            message: `${missing(`留言被擋下（S2-07）：#${n} 是設計圖的決策票，留言以「${WRONG_AUDIT_MARK}」開頭，`, '但查核留言必須以「【決定查核】」開頭。', ['缺少：「【決定查核】」開頭，與報告原樣、摘要值、處理結果三個部分。'])}\n${EXPLAIN}`,
          };
        }
      }
      const start = body.indexOf(AUDIT_MARK);
      if (start >= 0 && /(?:^|\n)\s*【決定查核】/.test(body)) {
        const v = judgeAuditComment(body.slice(start), ctx, `留言被擋下（S2-07）：`);
        if (v.violation) return { ...v, message: `${v.message}\n${EXPLAIN}` };
        last = v;
        continue;
      }
      // 1b. 圖的答案是「畫」的定案留言
      const final = body.indexOf('【定案】');
      const answer = final >= 0 ? findAnswer(body.slice(final))?.answer : null;
      if (answer === 'draw-atlas' || answer === 'draw-no-atlas') {
        const n = parseCommentTarget(op.text);
        if (!Number.isInteger(n)) continue;
        const folder = draftFolder(n, io);
        const v = await requireAudit({ kind: 'diagram', number: n, current: folder ? folderDigest(folder, io) : null, head: `留言被擋下（S2-07）：#${n} 的定案留言答「畫」，`, label: `#${n} 的設計圖`, cwd });
        if (v.violation) return { ...v, message: `${v.message}\n${EXPLAIN}` };
        last = v;
      }
    }
    // 1c. 建規格的子票
    for (const op of commentOps(event, classifyCreate)) {
      const parent = pendingBodyText(op).match(PARENT)?.[1];
      if (!parent) continue;
      const spec = await fetchIssue(Number(parent));
      if (!spec || !isSpecIssue(spec)) continue;
      const v = await requireAudit({ kind: 'spec', number: spec.number, current: outputDigest(spec.body ?? ''), head: `建票被擋下（S2-07）：要建規格 #${spec.number} 的子票，`, label: `規格 #${spec.number}`, cwd });
      if (v.violation) return { ...v, message: `${v.message}\n${EXPLAIN}` };
      last = v;
    }
    return last;
  };

  // 2. 提交：這次提交新增的圖冊目錄列
  const judgeCommit = async (event, map) => {
    const ops = commitOps(event);
    if (ops.length === 0) return { violation: false, reason: 'not-applicable' };
    const cwd = ops[0].cwd;
    const text = readAtlas({ cwd, command: ops[0].text, mode: 'commit' });
    if (typeof text !== 'string') return { violation: false, reason: 'atlas-unchanged' };
    const before = new Set(parseAtlasDirectory(readHeadAtlas({ cwd }) ?? '').map((r) => r.id));
    const legacy = new Set(map?.atlasLegacy?.ids ?? []);
    const io = makeFs(cwd);
    for (const row of parseAtlasDirectory(text)) {
      if (before.has(row.id) || legacy.has(row.id) || row.basis.length === 0) continue;
      let ticket = null;
      for (const n of row.basis) if (answerOf(await comments(n, { cwd })).answer === 'draw-atlas') ticket = n;
      if (ticket === null) continue;
      const v = await requireAudit({ kind: 'diagram', number: ticket, current: stemDigest(row.source, io), head: `提交被擋下（S2-07）：圖冊目錄新增的 ${row.id}，`, label: `#${ticket} 的設計圖`, cwd });
      if (v.violation) return v;
    }
    return { violation: false, reason: 'atlas-rows-ok' };
  };

  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name === 'Stop') return judgeDrafts(event, ctx);
      if (event?.tool_name !== 'Bash') return { violation: false, reason: 'not-applicable' };
      const commit = await judgeCommit(event, ctx.map);
      if (commit.reason !== 'not-applicable') return commit;
      return judgeComments(event, ctx);
    },
  };

  // 3. 結束回合：派過畫圖的工人，草案資料夾裡定案圖的草案
  async function judgeDrafts(event, ctx) {
    if (event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
    const { dispatched } = collectTickets(ctx.records());
    if (dispatched.size === 0) return { violation: false, reason: 'not-applicable' };
    const cwd = event.cwd || process.cwd();
    const io = makeFs(cwd);
    for (const n of [...dispatched].sort((a, b) => a - b)) {
      const files = sourceFilesIn(io.list(DRAFT_DIR(n)));
      if (files.length === 0) continue; // 沒有草案，或只有 options- 開頭的選項圖
      const folder = { dir: DRAFT_DIR(n), files };
      const v = await requireAudit({ kind: 'diagram', number: n, current: folderDigest(folder, io), head: `結束回合被擋下（S2-07）：#${n} 的定案圖草案要交給使用者，`, label: `#${n} 的定案圖草案`, cwd });
      if (v.violation) return v;
    }
    return { violation: false, reason: 'drafts-ok' };
  }
}

function defaultFetchIssue(n) {
  const t = fetchIssueWithGh(DEFAULT_REPO, n);
  if (!t) throw new GithubUnavailable('查不到票');
  return t;
}

function gitReadHeadAtlas({ cwd }) {
  try {
    const r = git(repoRoot(cwd), ['show', 'HEAD:docs/design-atlas/README.md']);
    return r.error || r.status !== 0 ? null : r.stdout;
  } catch {
    return null;
  }
}

// 從逐字稿讀交接工具（HANDBACK_TOOL）最後一次呼叫的報告。
// 讀不到逐字稿，或沒有交接呼叫時回傳 null。
function handbackReport(transcriptPath, readFile) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let text;
  try {
    text = readFile(transcriptPath);
  } catch {
    return null;
  }
  let found = null;
  for (const line of String(text).split('\n')) {
    if (!line.includes(HANDBACK_TOOL)) continue;
    try {
      const content = JSON.parse(line)?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content) if (b?.type === 'tool_use' && b.name === HANDBACK_TOOL && typeof b.input?.message === 'string') found = b.input.message;
    } catch {
      // 壞掉的行略過
    }
  }
  return found;
}
/**
 * 專用子代理回報時，在主控的活動紀錄記一筆 audit-report。
 * 只記摘要值，不記報告內容。
 * 報告先取 event.last_assistant_message。
 * 沒有時取交接工具的報告。
 * readFile 讀逐字稿，測試用它注入假的內容。
 */
export function auditReportActivity(event, readFile = (p) => fs.readFileSync(p, 'utf8')) {
  if (event?.hook_event_name !== 'SubagentStop' || event.agent_type !== AUDITOR_TYPE) return null;
  let digest = reportDigest(event.last_assistant_message ?? '');
  if (digest === null) {
    const handed = handbackReport(event.agent_transcript_path, readFile);
    digest = handed === null ? null : reportDigest(handed);
  }
  return digest === null ? null : { kind: 'audit-report', digest };
}
