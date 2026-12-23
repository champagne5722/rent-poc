// S1-06：主控結束回合時逐列檢查證明登記表（#668，規格 #658）。
// 程式不讀回覆的文字，改查這個對話做過什麼（活動紀錄，見 activity.mjs 的 extractProofActivities）。
// 登記表的位置是 docs/agents/proof-registry.md。只查「已生效」的列：「成品的位置」或「更新步驟的位置」還寫「尚未」的列不查。
//
// 每一列的條件放在 ROW_CONDITIONS。第一段只有高層設計圖列（S1-09、S1-10）有條件。登記表加一列、列的條件由後續的票補上時，在這張表加一筆就會自動納入，不必改檢查本身。
// 已生效的列在表上沒有條件時，不查，也不擋。
// 不依賴 Claude Code。GitHub 查詢、圖冊目錄與登記表的讀取都可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { ghFetchComments, ghFetchCommentsMany, gitReadAtlas, judgeS109, judgeS110, parseCloseTarget, repoRoot } from './atlas-checks.mjs';
import { atlasScope } from './atlas-scope.mjs';
import { checkStatus, GithubUnavailable } from './check-lib.mjs';
import { createCommentStore } from './comment-store.mjs';
import { defaultFreshDeps, evaluateFreshness } from './atlas-fresh-checks.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { createAuditCheck } from './decision-audit-checks.mjs';
import { createErrorLogCheck } from './error-log-checks.mjs';
import { demoRow } from './demo-checks.mjs';
import { findOperations } from './command-ops.mjs';
import { capMessage } from './lib.mjs';
import { judgeProgress } from './progress-checks.mjs';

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

/** 這次關票的指令要關的票號（#1346）：關票之前還沒有活動紀錄，所以由指令取。 */
function closeTargets(event) {
  try {
    const ops = findOperations(event.tool_input.command, (t) => (detectCheckpoint(t) === 'close' ? 'close' : null), { cwd: event.cwd || process.cwd() });
    return ops.map((op) => parseCloseTarget(op.text).number).filter(Number.isInteger);
  } catch {
    return [];
  }
}

/**
 * 專案進度這一列的觸發活動，與中文名稱。活動紀錄保留，#677（S2-01）用它決定「這個回合要不要查專案進度列」。
 */
export const PROGRESS_TRIGGERS = {
  'issue-create': '開票',
  'issue-close': '關票',
  'decision-comment': '送出定案留言',
  'pr-merge': '合併 PR',
  'worker-done': '工人回報完成',
};

const READS = { stop: '結束回合', close: '關票' };

// 專案進度（#677，S2-01）：條件是「最近一次寫入試算表的摘要值等於指令現在算出的摘要值」，判斷在 progress-checks.mjs。
// 這個回合有產品相關的觸發（開票、關票、定案留言、合併 PR、工人回報完成之中，改到產品的）才查（#720）。
// S2-01 還是 log-only 時，這一列不擋（S2-01 自己記錄）；S2-01 改成 block 之後，由這一列擋下。「呼叫過寫試算表的工具」不是這個條件。
async function progressRow(ctx) {
  if (ctx.map?.checks?.['S2-01']?.status !== 'block') return null;
  const v = await judgeProgress({ records: ctx.records(), deps: { ...ctx.progressDeps, logDir: ctx.logDir, cwd: ctx.cwd }, head: `${READS[ctx.phase]}被擋下（S1-06，` });
  return v.violation ? { reason: v.reason, message: v.message.replace(/專案進度被擋下：/, '專案進度）：') } : null;
}

// 高層設計圖（#1346）：只查這個對話動過的列，範圍的算法在 atlas-scope.mjs。沒有相關的列時不向 GitHub 查任何票。
async function atlasRow(ctx) {
  const { cwd, comments, readAtlas, legacyIds } = ctx;
  const records = ctx.records();
  const head = `${READS[ctx.phase]}被擋下（S1-06，高層設計圖）：`;
  const text = readAtlas({ cwd, mode: 'current' });
  if (typeof text !== 'string') throw new Error('讀不到圖冊目錄');
  const scope = await atlasScope({ records, text, deps: ctx.fresh, cwd, closing: ctx.closing });
  // 需要留言的票先用一次批次查詢取回，之後同一張票不再查
  await ctx.prefetch(scope.tickets, { cwd });
  const closed = [...new Set(records.filter((r) => r?.type === 'activity' && r.kind === 'issue-close' && Number.isInteger(r.issue)).map((r) => r.issue))];
  // S1-09：這個對話關過的票，答「畫，放圖冊」的，圖冊目錄必須有它
  for (const n of closed) {
    const v = judgeS109(n, await comments(n, { cwd }), () => text, { head: `${head}#${n} ` });
    if (v.violation) return v;
  }
  // S1-10：相關的目錄列對得到「畫，放圖冊」的答案
  const v = await judgeS110(text, legacyIds, (n) => comments(n, { cwd }), { head, onlyIds: scope.ids });
  if (v.violation) return v;
  // S2-02（#678）：圖不得比依據舊、頁面與目錄一致、結束回合前已發佈。S2-02 還是 log-only 時由它自己的檢查記錄，這裡不擋。
  if (checkStatus(ctx.map, 'S2-02') === 'block') {
    return evaluateFreshness({ cwd, phase: ctx.phase === 'stop' ? 'stop' : 'publish', records, deps: ctx.fresh, head: `${head}（S2-02）`, onlyIds: scope.ids });
  }
  return null;
}

// 查核報告（#685，S2-07）：登記表有這一列、而且已生效之後，S1-06 也查它。條件是「定案圖的草案有不過期的查核報告」，判斷在 decision-audit-checks.mjs。
// S2-07 還是 log-only 時，這一列不擋（S2-07 自己記錄）。
async function auditRow(ctx) {
  if (ctx.map?.checks?.['S2-07']?.status !== 'block' || ctx.phase !== 'stop') return null;
  const v = await createAuditCheck(ctx.auditDeps).evaluate({ hook_event_name: 'Stop', cwd: ctx.cwd }, { records: ctx.records });
  return v.violation ? { reason: v.reason, message: v.message.replace(/^結束回合被擋下（S2-07）：/, `${READS[ctx.phase]}被擋下（S1-06，查核報告）：`) } : null;
}

// 出錯紀錄（#686，S2-09）：登記表有這一列、而且已生效之後，S1-06 也查它。條件是「這個對話送出的回顧留言，出錯紀錄都有一筆指到」，判斷在 error-log-checks.mjs。
// S2-09 還是 log-only 時，這一列不擋（S2-09 自己記錄）。登記表那一列還沒生效時，這一列不動作。
async function errorLogRow(ctx) {
  if (ctx.map?.checks?.['S2-09']?.status !== 'block' || ctx.phase !== 'stop') return null;
  const v = await createErrorLogCheck(ctx.errorLogDeps).evaluate({ hook_event_name: 'Stop', cwd: ctx.cwd }, { records: ctx.records });
  return v.violation ? { reason: v.reason, message: v.message.replace(/^結束回合被擋下（S2-09，出錯紀錄）：/, `${READS[ctx.phase]}被擋下（S1-06，出錯紀錄）：`) } : null;
}

/**
 * 每一列的條件。key 是列名稱的開頭。phases 是在哪些時間點查：stop（結束回合）、close（關票之前）。
 * check(ctx) 回傳 null（通過）或 { reason, message }，可以是 async。
 * 後續的票要補某一列的條件時，在這裡加一筆。
 */
export const ROW_CONDITIONS = [
  { key: '專案進度', phases: ['stop'], check: progressRow },
  { key: '高層設計圖', phases: ['stop', 'close'], check: atlasRow },
  { key: '產品 demo', phases: ['stop'], check: demoRow },
  { key: '查核報告', phases: ['stop'], check: auditRow },
  { key: '出錯紀錄', phases: ['stop'], check: errorLogRow },
];

/**
 * 建 S1-06。
 * readRegistry({ cwd })：回傳登記表全文。fetchComments(number, { cwd })：回傳留言陣列，查不到丟 GithubUnavailable。
 * readAtlas({ cwd, mode })：回傳圖冊目錄全文。conditions：每一列的條件，預設是 ROW_CONDITIONS。
 * fetchManyComments(numbers, { cwd })：一次回傳多張票的留言 Map，沒有注入而 fetchComments 是預設值時用 GraphQL。
 * fresh：S2-02 用的讀取與時間查詢，沒有給的欄位用預設值；預設的 ticketTime 走和 S1-09、S1-10 同一份留言快取。
 */
export function createProofChecks({
  readRegistry = ({ cwd }) => fs.readFileSync(path.join(repoRoot(cwd), PROOF_REGISTRY), 'utf8'),
  fetchComments = ghFetchComments,
  fetchManyComments = fetchComments === ghFetchComments ? ghFetchCommentsMany : undefined,
  readAtlas = gitReadAtlas,
  conditions = ROW_CONDITIONS,
  fresh = {},
  progress = {},
  demo = {},
  audit = {},
  errorLog = {},
} = {}) {
  // 同一組檢查內，同一張票只查一次（含 S1-09、S1-10 與 S2-02）。結束回合的 hook 每次是新的行程，試跑才會多次用到。
  const store = createCommentStore({ fetchComments, fetchMany: fetchManyComments });
  const freshDeps = { ...defaultFreshDeps({ fetchComments: store.get }), ...fresh };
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
      const comments = (n, opts) => store.get(n, opts);
      const closing = phase === 'close' ? closeTargets(event) : [];
      const rowCtx = { phase, cwd, comments, prefetch: store.prefetch, closing, readAtlas, legacyIds: ctx.map?.atlasLegacy?.ids, records: ctx.records, map: ctx.map, fresh: freshDeps, logDir: ctx.logDir, progressDeps: progress, demoDeps: demo, auditDeps: audit, errorLogDeps: errorLog };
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
