// S1-06：主控結束回合時逐列檢查證明登記表（#668，規格 #658）。
// 程式不讀回覆的文字，改查這個對話做過什麼（活動紀錄，見 activity.mjs 的 extractProofActivities）。
// 登記表的位置是 docs/agents/proof-registry.md。只查「已生效」的列：「成品的位置」或「更新步驟的位置」還寫「尚未」的列不查。
//
// 每一列的條件放在 ROW_CONDITIONS。登記表加一列、列的條件由後續的票補上時，在這張表加一筆就會自動納入，不必改檢查本身。
// 已生效的列在表上沒有條件時，不查，也不擋。
// 不依賴 Claude Code。GitHub 查詢、圖冊目錄與登記表的讀取都可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { ghFetchComments, gitReadAtlas, judgeS109, judgeS110, repoRoot } from './atlas-checks.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { capMessage } from './lib.mjs';

export const PROOF_REGISTRY = 'docs/agents/proof-registry.md';
const NOT_READY = '尚未';

/** 解析登記表。回傳 [{ name, cells, inEffect }]。任何一格寫著「尚未」的列還沒生效。 */
export function parseProofRegistry(text) {
  const lines = String(text).split('\n');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const rows = [];
  let inTable = false;
  for (const l of lines) {
    if (!l.trim().startsWith('|')) {
      if (inTable) break;
      continue;
    }
    const c = cells(l);
    if (!inTable) {
      if (c[0] !== '使用者要看的證明') continue;
      inTable = true;
      continue;
    }
    if (c.every((x) => /^:?-+:?$/.test(x))) continue;
    rows.push({ name: c[0], cells: c, inEffect: !c.some((x) => x.includes(NOT_READY)) });
  }
  return rows;
}

/** 關票之前的事件：PreToolUse 的 Bash，指令裡有關票的陳述。 */
export function isCloseEvent(event) {
  if (event?.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash' || typeof event.tool_input?.command !== 'string') return false;
  try {
    return findOperations(event.tool_input.command, (t) => (detectCheckpoint(t) === 'close' ? 'close' : null), { cwd: event.cwd || process.cwd() }).length > 0;
  } catch {
    return false;
  }
}

/** 專案進度這一列看的觸發活動，與中文名稱（訊息用）。 */
export const PROGRESS_TRIGGERS = {
  'issue-create': '開票',
  'issue-close': '關票',
  'decision-comment': '送出定案留言',
  'pr-merge': '合併 PR',
  'worker-done': '工人回報完成',
};

const READS = { stop: '結束回合', close: '關票' };

function progressRow(ctx) {
  const records = ctx.records().filter((r) => r?.type === 'activity');
  let lastTrigger = -1;
  records.forEach((r, i) => {
    if (r.kind in PROGRESS_TRIGGERS) lastTrigger = i;
  });
  if (lastTrigger < 0) return null;
  if (records.some((r, i) => i > lastTrigger && r.kind === 'progress-update')) return null;
  const done = [...new Set(records.filter((r) => r.kind in PROGRESS_TRIGGERS).map((r) => PROGRESS_TRIGGERS[r.kind]))].join('、');
  return {
    reason: 'progress-not-updated',
    message: [
      `${READS[ctx.phase]}被擋下（S1-06，專案進度）：這個對話做過「${done}」，最後一次之後沒有更新專案進度。`,
      '補法：照 docs/agents/pm-dashboard.md 的更新步驟，先查 GitHub 的事實，再改 Sheets 的「規格」與「功能」兩個分頁；demo 換版時改儀表板那一行。',
    ].join('\n'),
  };
}

async function atlasRow(ctx) {
  const { cwd, comments, readAtlas, legacyIds } = ctx;
  const closed = [...new Set(ctx.records().filter((r) => r?.type === 'activity' && r.kind === 'issue-close' && Number.isInteger(r.issue)).map((r) => r.issue))];
  const head = `${READS[ctx.phase]}被擋下（S1-06，高層設計圖）：`;
  // S1-09：這個對話關過的票，答「畫，放圖冊」的，圖冊目錄必須有它
  for (const n of closed) {
    const v = judgeS109(n, await comments(n, { cwd }), () => readAtlas({ cwd, mode: 'current' }), { head: `${head}#${n} ` });
    if (v.violation) return v;
  }
  // S1-10：目錄每一列對得到「畫，放圖冊」的答案
  const text = readAtlas({ cwd, mode: 'current' });
  if (typeof text !== 'string') throw new Error('讀不到圖冊目錄');
  const v = await judgeS110(text, legacyIds, (n) => comments(n, { cwd }), { head });
  return v.violation ? v : null;
}

// 產品 demo：條件由後續的票補上（demo 落後的判斷需要「已記下的結果」，目前沒有）。
function demoRow() {
  return null;
}

/**
 * 每一列的條件。key 是列名稱的開頭。phases 是在哪些時間點查：stop（結束回合）、close（關票之前）。
 * check(ctx) 回傳 null（通過）或 { reason, message }，可以是 async。
 * 後續的票要補某一列的條件時，在這裡加一筆。
 */
export const ROW_CONDITIONS = [
  { key: '專案進度', phases: ['stop'], check: progressRow },
  { key: '高層設計圖', phases: ['stop', 'close'], check: atlasRow },
  { key: '產品 demo', phases: ['stop', 'close'], check: demoRow },
];

/**
 * 建 S1-06。
 * readRegistry({ cwd })：回傳登記表全文。fetchComments(number, { cwd })：回傳留言陣列，查不到丟 GithubUnavailable。
 * readAtlas({ cwd, mode })：回傳圖冊目錄全文。conditions：每一列的條件，預設是 ROW_CONDITIONS。
 */
export function createProofChecks({
  readRegistry = ({ cwd }) => fs.readFileSync(path.join(repoRoot(cwd), PROOF_REGISTRY), 'utf8'),
  fetchComments = ghFetchComments,
  readAtlas = gitReadAtlas,
  conditions = ROW_CONDITIONS,
} = {}) {
  // 同一組檢查內，同一張票只查一次。結束回合的 hook 每次是新的行程，試跑才會多次用到。
  const memo = new Map();
  const s106 = {
    id: 'S1-06',
    evaluate: async (event, ctx) => {
      const stopEvent = event?.hook_event_name === 'Stop';
      if (stopEvent && (event.agent_id || event.turn_end === false)) return { violation: false, reason: 'not-applicable' };
      if (!stopEvent && !isCloseEvent(event)) return { violation: false, reason: 'not-applicable' };
      const phase = stopEvent ? 'stop' : 'close';
      const cwd = event.cwd || process.cwd();
      const rows = parseProofRegistry(readRegistry({ cwd })).filter((r) => r.inEffect);
      if (rows.length === 0) throw new Error('登記表沒有已生效的列');
      const comments = async (n, opts) => {
        if (!memo.has(n)) memo.set(n, await fetchComments(n, opts));
        return memo.get(n);
      };
      const rowCtx = { phase, cwd, comments, readAtlas, legacyIds: ctx.map?.atlasLegacy?.ids, records: ctx.records };
      const violations = [];
      let unavailable = null;
      for (const row of rows) {
        const cond = conditions.find((c) => row.name.startsWith(c.key) && c.phases.includes(phase));
        if (!cond) continue;
        try {
          const v = await cond.check(rowCtx);
          if (v) violations.push(v);
        } catch (e) {
          if (!(e instanceof GithubUnavailable)) throw e;
          unavailable = e;
        }
      }
      if (violations.length > 0) {
        return { violation: true, reason: violations[0].reason, message: capMessage(violations.map((v) => v.message)) };
      }
      if (unavailable) throw unavailable;
      return { violation: false, reason: 'all-rows-ok' };
    },
  };
  return { s106 };
}
