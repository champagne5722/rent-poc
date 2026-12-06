// 完成檢查的 hook 入口（#307）。事件：Stop、SubagentStop，以及工人用交接工具（SubagentHandback）回報前的 PreToolUse。
//
// 流程：
// 1. 取得工人的報告。交接工具的報告在 tool_input.message，Stop 與 SubagentStop 的報告在 last_assistant_message。
// 2. 問 resolveContext 這個工人被指派哪個 skill（讀派工紀錄），以及總開關 enforce。查不到指派或沒指派 skill 就放行；工人查不到指派時留一筆 no-assignment 紀錄。
// 3. 用 checkCompletion 檢查產出物。通過就放行。
// 4. 沒過：enforce 是 false 時只記錄，結束碼 0。enforce 是 true 時結束碼 2 加 stderr 的缺少項目，工人會繼續工作。
//
// 防無限迴圈：同一個工人（agent_id，沒有時用 session_id）最多被擋下 MAX_BLOCKS 次，之後放行並記錄。
// 交接工具通過後會留下標記，之後同一個工人的 SubagentStop 直接放行，因為那時的最後訊息不一定重述編號。
// 放行優先：hook 自己出錯、逾時、讀不到 issue、gh 失敗時一律放行（結束碼 0）並在 errors.jsonl 寫一筆 error 紀錄，不卡住任何對話。
//
// 紀錄（only-log、release-after-limit、error）都是 JSON Lines，帶 agent_id、agent_type 與事件頂層欄位名稱（event_keys），不記欄位內容，做法與 lib.mjs 的 baseRecord 一致。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkStatus } from './check-lib.mjs';
import { checkCompletion, DEFAULT_REPO, fetchCommentsWithGh, fetchIssueWithGh, fetchPrStateWithGh, fetchPrWithGh, hasChecklist } from './completion-checks.mjs';
import { findAssignment } from './dispatch-rules.mjs';
import { isMainStop, recordAuditReport, recordWorkerDone, runStopChecks } from './stop-lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { appendRecord, baseRecord, defaultLogDir, defaultRoot, DEFAULT_MAP_PATH, errorLogPath, HANDBACK_TOOL, isEnforced, loadLogPath, loadMap, loadMapChecked } from './lib.mjs';

export const MAX_BLOCKS = 2;

/**
 * 這個工人被指派哪個 skill，以及總開關。
 * 指派來自派工紀錄（dispatch-rules.mjs 的 findAssignment，#305），不讀環境變數。查不到指派時 assigned 是 false、skill 是 null。
 * 指派的 skill 是 none 時，skill 也是 null，assigned 是 true。
 * enforce 只有一個來源：skill-map.json 的 enforce 欄位（lib.mjs 的 loadMapChecked 與 isEnforced）。讀不到時當成 false。
 * @returns {{ skill: string|null, source: number|null, repo: string, enforce: boolean, assigned: boolean }}
 */
export function resolveContext(event, { mapPath = DEFAULT_MAP_PATH, logDir } = {}) {
  const assignment = findAssignment(logDir, { agentId: event?.agent_id });
  const source = assignment?.source;
  return {
    skill: assignment?.skill && assignment.skill !== 'none' ? assignment.skill : null,
    skills: Array.isArray(assignment?.skills) ? assignment.skills : [],
    source: Number.isInteger(source) ? source : null,
    repo: DEFAULT_REPO,
    enforce: isEnforced(loadMapChecked(mapPath).map),
    assigned: assignment !== null,
  };
}

/** 擋下次數、通過標記與紀錄的儲存。放在本機暫存目錄，不進版本控制。 */
export function createFileStore(dir) {
  const file = (key, kind) => path.join(dir, `${kind}-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`);
  return {
    dir,
    blocks(key) {
      try {
        return Number(fs.readFileSync(file(key, 'blocks'), 'utf8')) || 0;
      } catch {
        return 0;
      }
    },
    addBlock(key) {
      fs.mkdirSync(dir, { recursive: true });
      const n = this.blocks(key) + 1;
      fs.writeFileSync(file(key, 'blocks'), String(n));
      return n;
    },
    markPassed(key) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file(key, 'passed'), '1');
    },
    isPassed(key) {
      return fs.existsSync(file(key, 'passed'));
    },
  };
}

/**
 * 這個工人載入過的 skill 名稱。資料來源是 load-recorder 寫的載入紀錄（lib.mjs 的 loadLogPath）。
 * 工人是子代理（事件有 agent_id）時，只算同一個 agent_id 的紀錄。檔案不存在代表沒載入過。其他讀取錯誤丟出例外，由 decide 放行。
 */
export function loadedSkills(logDir, event) {
  let text;
  try {
    text = fs.readFileSync(loadLogPath(logDir, event?.session_id), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const agentId = event?.agent_id || null;
  const names = new Set();
  for (const line of text.split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.type === 'load' && (!agentId || r.agent_id === agentId)) names.add(r.skill);
  }
  return [...names];
}

/**
 * 這個工人執行過的檢查腳本（tool-run-recorder 寫的紀錄），由舊到新。規則與 loadedSkills 相同：子代理只算同一個 agent_id。
 */
export function toolRuns(logDir, event) {
  let text;
  try {
    text = fs.readFileSync(loadLogPath(logDir, event?.session_id), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const agentId = event?.agent_id || null;
  const runs = [];
  for (const line of text.split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.type === 'tool-run' && (!agentId || r.agent_id === agentId)) runs.push({ kind: r.kind, target: r.target ?? null, targets: r.targets ?? null, ok: r.ok ?? null, scope: r.scope ?? null, ts: r.ts ?? null });
  }
  return runs;
}

/** 這個工人第一次載入各 skill 的時間（ISO 字串）。規則與 loadedSkills 相同。 */
export function loadTimes(logDir, event) {
  let text;
  try {
    text = fs.readFileSync(loadLogPath(logDir, event?.session_id), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
  const agentId = event?.agent_id || null;
  const times = {};
  for (const line of text.split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.type === 'load' && (!agentId || r.agent_id === agentId) && (!times[r.skill] || r.ts < times[r.skill])) times[r.skill] = r.ts;
  }
  return times;
}

function reportOf(event) {
  if (event.hook_event_name === 'PreToolUse') {
    return event.tool_name === HANDBACK_TOOL ? String(event.tool_input?.message ?? '') : null;
  }
  if (event.hook_event_name === 'Stop' || event.hook_event_name === 'SubagentStop') {
    return String(event.last_assistant_message ?? '');
  }
  return null;
}

/**
 * 判斷一個事件。任何例外都放行並寫 error 紀錄。
 * @returns {Promise<{ block: boolean, message?: string }>}
 */
export async function decide(event, deps) {
  const { store, fetchIssue, fetchPr, fetchPrState, fetchComments, mapPath, root, fileExists, readFile, stopChecks } = deps;
  const record = (type, extra) => {
    try {
      appendRecord(path.join(store.dir, 'completion.jsonl'), { ...baseRecord(type, event), ...extra });
    } catch {
      // 紀錄寫不進去也不能卡住工作
    }
  };
  const key = event?.agent_id || event?.session_id || 'unknown';
  try {
    // 工人回報完成：在主控的活動紀錄記一筆，S1-06 的專案進度那一列用它判斷（#668）
    if (event?.hook_event_name === 'SubagentStop') {
      recordWorkerDone(store.dir, event);
      recordAuditReport(store.dir, event);
    }
    // 主控自己的結束回合（#668）：交給結束回合的共用入口，不走工人的完成檢查表
    if (stopChecks && isMainStop(event)) {
      const r = await stopChecks(event);
      return r?.block ? { block: true, message: r.message } : { block: false };
    }
    const report = reportOf(event);
    if (report === null) return { block: false };

    const ctx = resolveContext(event, { mapPath, logDir: store.dir });
    if (!ctx.assigned) {
      // 工人（有 agent_id）查不到指派：放行並留一筆紀錄。主控自己的 Stop 沒有 agent_id，不是工人，不記。
      if (event.agent_id) record('no-assignment', { key });
      return { block: false };
    }
    // 派工同時指定 implement 與別的 skill 時，以 implement 為準（#454）。
    const skill = ctx.skills.includes('implement') ? 'implement' : ctx.skill;
    if (!skill || !hasChecklist(skill)) return { block: false };
    // 唯讀的決定查核代理不畫圖，不套用 diagram-design 的條件（#732）
    if (skill === 'diagram-design' && event.agent_type === 'decision-auditor') return { block: false };

    if (event.hook_event_name !== 'PreToolUse' && store.isPassed(key)) return { block: false };

    const loaded = loadedSkills(store.dir, event);
    const runs = skill === 'diagram-design' || skill === 'implement' ? toolRuns(store.dir, event) : [];
    const result = await checkCompletion({
      basisRequired: basisRequired(mapPath),
      skill,
      skills: ctx.skills,
      loadTimes: skill === 'implement' ? loadTimes(store.dir, event) : {},
      report,
      source: ctx.source,
      repo: ctx.repo,
      fetchIssue,
      fetchPr,
      fetchPrState,
      fetchComments,
      loaded,
      toolRuns: runs,
      root: root ?? defaultRoot(),
      ...(fileExists ? { fileExists } : {}),
      ...(readFile ? { readFile } : {}),
    });
    if (result.notes?.length) record('release-note', { key, skill, notes: result.notes });
    if (result.ok) {
      store.markPassed(key);
      return { block: false };
    }

    const list = result.missing.map((m) => `- ${m}`).join('\n');
    if (!ctx.enforce) {
      record('only-log', { key, skill, missing: result.missing });
      return { block: false };
    }
    if (store.blocks(key) >= MAX_BLOCKS) {
      record('release-after-limit', { key, skill, missing: result.missing });
      return { block: false };
    }
    const n = store.addBlock(key);
    return {
      block: true,
      message: `完成檢查未通過（skill：${skill}，第 ${n} 次，上限 ${MAX_BLOCKS} 次）。補齊下列項目後再回報：\n${list}`,
    };
  } catch (err) {
    try {
      appendRecord(errorLogPath(store.dir), { ...baseRecord('error', event), hook: 'completion-gate', key, message: String(err?.message ?? err) });
    } catch {
      // 無處可記，放行
    }
    return { block: false };
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const store = createFileStore(defaultLogDir(process.env));
  let event = null;
  try {
    event = JSON.parse(await readStdin());
    const stopChecks = (e) => runStopChecks(e, loadMap(process.env.SKILL_FLOW_MAP || undefined), createStopChecks(), { env: process.env });
    const result = await decide(event, { store, stopChecks, fetchIssue: fetchIssueWithGh, fetchPr: fetchPrWithGh, fetchPrState: fetchPrStateWithGh, fetchComments: fetchCommentsWithGh });
    if (!result.block) return 0;
    process.stderr.write(`${result.message}\n`);
    return 2;
  } catch (err) {
    try {
      appendRecord(errorLogPath(store.dir), { ...baseRecord('error', event), hook: 'completion-gate', message: String(err?.message ?? err) });
    } catch {
      // 無處可記，放行
    }
    return 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}

/** S2-05（#681）：狀態是 block 且 enforce 是 true 時，完成檢查表才要求「依據的決定」。 */
function basisRequired(mapPath) {
  try {
    const { map } = loadMapChecked(mapPath);
    return isEnforced(map) && checkStatus(map, 'S2-05') === 'block';
  } catch {
    return false;
  }
}
