// 產出物閘門與角色標記的函式（#303）。規格是 #298。
// 不依賴 Claude Code：輸入事件、對照表與環境，輸出決策。共用函式留在 lib.mjs，這裡只放 #303 的新邏輯。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commentBodyHead } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { MAP_LABEL, WAYFINDER_PREREQS } from './completion-checks.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';
import { baseRecord, isEnforced, loadLogPath, MAP_PATH_HINT, skillNames } from './lib.mjs';

// ---- 角色標記 ----
// 標記放在載入紀錄的目錄底下的 roles/（預設 <repo 根目錄>/.claude/skill-flow-loads/roles/），不納入版本控制。
// 有任一標記就是工作對話，沒有標記一律視為主控。
// 標記有三種範圍：
//   agent-<agent_id>.json    一個子代理。SubagentStart 事件寫入。
//   session-<session_id>.json 一個獨立對話。派工的主控用 mark-worker.mjs --session 寫入。
//   root.json                 這個工作目錄（worktree）內的所有對話。派工的主控用 mark-worker.mjs --root 寫入。
// 載入紀錄與標記都跟著 hook 的根目錄走，所以工人在 worktree 內時，兩者都寫在 worktree 的 .claude/skill-flow-loads/。

const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
export const rolesDir = (logDir) => path.join(logDir, 'roles');

/** 寫一個工作對話標記。agentId、sessionId 都沒給時，寫 root 標記。 */
export function markWorker(logDir, { agentId, sessionId, agentType, source = 'manual' } = {}) {
  const dir = rolesDir(logDir);
  fs.mkdirSync(dir, { recursive: true });
  const name = agentId ? `agent-${safeName(agentId)}.json` : sessionId ? `session-${safeName(sessionId)}.json` : 'root.json';
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    `${JSON.stringify({ role: 'worker', ts: new Date().toISOString(), agent_id: agentId ?? null, session_id: sessionId ?? null, agent_type: agentType ?? null, source })}\n`,
  );
  return file;
}

/** 這個事件來自主控還是工作對話。讀不到標記一律視為主控。 */
export function roleOf(logDir, event) {
  const dir = rolesDir(logDir);
  const names = ['root.json'];
  if (event?.session_id) names.push(`session-${safeName(event.session_id)}.json`);
  if (event?.agent_id) names.push(`agent-${safeName(event.agent_id)}.json`);
  return names.some((n) => fs.existsSync(path.join(dir, n))) ? 'worker' : 'controller';
}

// ---- 載入紀錄 ----

/**
 * 讀這個事件發出者自己的載入紀錄（同一個 agent_id，主控是沒有 agent_id）。子代理不能借主控的載入。
 * 先讀 hook 執行處的資料夾，再讀主要工作目錄的資料夾（worktree 內的工人，#372）。
 * 檔案不存在算沒有紀錄。其他讀取失敗（權限、是資料夾）回報 unreadable，呼叫端放行並留紀錄。
 */
function readFiltered(logDir, event, types) {
  const agent = event?.agent_id || null;
  const records = [];
  let unreadable = false;
  for (const dir of sharedLogDirs(logDir)) {
    let text;
    try {
      text = fs.readFileSync(loadLogPath(dir, event?.session_id), 'utf8');
    } catch (e) {
      if (e?.code !== 'ENOENT') unreadable = true;
      continue;
    }
    for (const line of text.split('\n').filter(Boolean)) {
      try {
        const r = JSON.parse(line);
        if (types.includes(r.type) && (r.agent_id || null) === agent) records.push(r);
      } catch {
        // 壞掉的一行略過
      }
    }
  }
  return { records, unreadable };
}

/** 發出者自己的載入紀錄。 */
export const readLoads = (logDir, event) => readFiltered(logDir, event, ['load']);

/** 發出者自己的載入與活動紀錄，依寫入的先後排列（#665）。檢查用檔案裡的順序比較先後，不比時間。 */
export const readSessionRecords = (logDir, event) => readFiltered(logDir, event, ['load', 'activity']);

/** 這個事件的發出者是否載入過某個 skill。 */
export const hasLoadedBy = (logDir, event, skill) => readLoads(logDir, event).records.some((r) => r.skill === skill);

// ---- 建 issue 的偵測 ----

const GH_CREATE = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*gh\b[^;&|\n]*?\bissue\s+create\b/;
const GH_API = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*gh\s+api\b([^;&|\n]*)/;
const ISSUES_ENDPOINT = /(?:^|[\s"'])\/?repos\/[^\s/"']+\/[^\s/"']+\/issues(?=$|[\s"'])/;
const WRITES = /(?:-X\s*POST|--method[\s=]POST|\s-[fF]\s|\s--(?:field|raw-field)[\s=]|\s--input\s)/i;

/** 命令是否建立新 issue：`gh issue create`，或 `gh api` 對 `repos/<owner>/<repo>/issues` 的寫入。留言與子 issue 連結不算。 */
export function detectIssueCreate(command) {
  if (typeof command !== 'string') return false;
  if (GH_CREATE.test(command)) return true;
  const api = command.match(GH_API);
  return Boolean(api && ISSUES_ENDPOINT.test(api[1]) && WRITES.test(` ${api[1]}`));
}

// ---- 建地圖 issue 的偵測（#575） ----

const tokenizeCommand = (text) => {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(String(text)); m; m = re.exec(String(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
};
const hasMapLabel = (value) => String(value ?? '').split(/[\s,\[\]"']+/).includes(MAP_LABEL);

/**
 * 這個建 issue 的陳述是否帶 wayfinder:map 標籤。看三種寫法：
 * `gh issue create` 的 `--label`、`-l`（含 `=` 寫法與逗號分隔），以及 `gh api` 的 `-f`、`-F`、`--field`、`--raw-field` 欄位 `labels[]=` 或 `labels=`。
 * 限制：標籤放在 `--input` 檔案或變數裡時看不到，視為不帶標籤。
 */
export function detectMapCreate(text) {
  const tokens = tokenizeCommand(text);
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--label' || t === '-l') {
      if (hasMapLabel(tokens[i + 1])) return true;
    } else if (/^--label=/.test(t)) {
      if (hasMapLabel(t.slice('--label='.length))) return true;
    } else if (t === '-f' || t === '-F' || t === '--field' || t === '--raw-field') {
      const v = tokens[i + 1] ?? '';
      if (/^labels(?:\[\])?=/.test(v) && hasMapLabel(v.slice(v.indexOf('=') + 1))) return true;
    }
  }
  return false;
}

// ---- 文件類與程式碼 ----

// 對照表沒有 documentPatterns 欄位時的預設：Markdown 與 docs/ 底下的檔案。
export const DEFAULT_DOCUMENT_PATTERNS = ['**/*.md', 'docs/**'];

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** 相對於 repo 根目錄的路徑是否為文件類。 */
export function isDocPath(relPath, patterns = DEFAULT_DOCUMENT_PATTERNS) {
  return patterns.some((p) => globToRegex(p).test(relPath));
}

/**
 * 「改程式碼」：檔案在某個 git repo 內、沒被 .gitignore 排除（受版本控制），而且不是文件類。
 * 以檔案自己所在的 repo 判斷，所以主控改工人 worktree 內的檔案也算。任何一步失敗都回傳 false（放行）。
 */
export function isCodeFile(filePath, { patterns = DEFAULT_DOCUMENT_PATTERNS, cwd = process.cwd() } = {}) {
  try {
    const abs = path.resolve(cwd, filePath);
    let dir = path.dirname(abs);
    while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
    const top = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    if (top.status !== 0) return false;
    const toplevel = fs.realpathSync(top.stdout.trim());
    // 新檔案的目錄可能還不存在：只對存在的那一層取 realpath，其餘接在後面
    const real = path.join(fs.realpathSync(dir), path.relative(dir, abs));
    const rel = path.relative(toplevel, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    if (isDocPath(rel, patterns)) return false;
    return spawnSync('git', ['-C', toplevel, 'check-ignore', '-q', '--', rel]).status === 1;
  } catch {
    return false;
  }
}

// ---- 決策 ----

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const ISSUE_SKILL = 'to-tickets';

/** 建 issue 的負責 skill 清單（#373）。取自對照表的 issueCreateOwners，沒有時退回只有 to-tickets。 */
export function issueCreateOwners(map) {
  const list = Array.isArray(map?.issueCreateOwners) ? map.issueCreateOwners.filter((n) => typeof n === 'string' && n) : [];
  return list.length > 0 ? list : [ISSUE_SKILL];
}

const SEVERITY = { allow: 0, note: 1, warn: 2, block: 3 };

/** 多個結果取最嚴重的一個。全部放行時回傳 { action: 'allow' }。 */
export function worstResult(results) {
  const worst = results.reduce((w, r) => (SEVERITY[r.action] > SEVERITY[w.action] ? r : w), { action: 'allow' });
  return worst.action === 'allow' ? { action: 'allow' } : worst;
}

/**
 * 判斷一次工具呼叫，一個指令含多個建 issue 時各回傳一筆（#372）。
 * ctx：{ role, hasLoaded(skill), loadUnreadable(), isCodeFile(path), readFile, home }。
 * 對照表的 enforce 是 true 時，違規回傳 action: 'block'。不是 true 時，同樣情況回傳 'warn'（只記錄，不擋下）。
 * 載入紀錄讀不到（loadUnreadable）時不擋，回傳 action: 'note'、reason: 'load-log-unreadable'。
 * 建 issue 的內文用 --body-file 傳入且讀不到時，放行並回傳 note、reason: 'body-unreadable'。
 * 放行的操作回傳 { action: 'allow', reason: 'loaded', op: true }，閘門把它也寫成一筆紀錄。
 */
export function decideArtifacts(event, map, ctx = {}) {
  const tool = event?.tool_name;
  const input = event?.tool_input ?? {};
  if (!map) return [{ action: 'allow' }];
  const level = isEnforced(map) ? 'block' : 'warn';
  const table = () => [`所有 skill 的名稱：${skillNames(map)}`, `名稱、情境與 SKILL.md 位置查對照表：${MAP_PATH_HINT}`].join('\n');

  if (tool === 'Bash' && typeof input.command === 'string') {
    let ops;
    try {
      ops = findOperations(input.command, (t) => (detectIssueCreate(t) ? 'issue-create' : null), { cwd: event.cwd || process.cwd() });
    } catch {
      ops = detectIssueCreate(input.command) ? [{ kind: 'issue-create', text: input.command, heredoc: null, cwd: event.cwd || process.cwd(), written: new Map() }] : [];
    }
    if (ops.length > 0) {
      const owners = issueCreateOwners(map);
      const entries = owners.map((n) => map.skills.find((e) => e.name === n)).filter(Boolean);
      return ops.map((op) => {
        // 建地圖 issue（#575）：wayfinder 步驟 1 的前置 skill 必須載入過。標準與完成檢查表同一處（WAYFINDER_PREREQS）。
        if (detectMapCreate(op.text)) {
          const groups = [{ any: ['wayfinder'], role: '立地圖的流程本身' }, ...WAYFINDER_PREREQS];
          const lacking = groups.filter((g) => !g.any.some((n) => ctx.hasLoaded?.(n)));
          if (lacking.length === 0) return { action: 'allow', reason: 'map-prereqs-loaded', skill: 'wayfinder', op: true };
          if (ctx.loadUnreadable?.()) return { action: 'note', reason: 'load-log-unreadable', skill: 'wayfinder' };
          return {
            action: level,
            reason: 'map-prereq-missing',
            skill: lacking[0].any[0],
            message: [
              '建地圖 issue 被擋下：這個對話還沒載入 `wayfinder` 流程規定的前置 skill。',
              ...lacking.map((g) => `缺少 ${g.any.map((n) => `\`${n}\``).join(' 或 ')}：${g.role}。`),
              '先讀完缺少的 SKILL.md（或用 Skill 工具載入），照 `wayfinder` 步驟 1 與 2 做完，再重新建地圖 issue。',
              '使用者能用 `[skip-flow]` 放行這一次。',
              table(),
            ].join('\n'),
          };
        }
        if (entries.length === 0) return { action: 'allow', op: true, reason: 'no-owner-skill' };
        const loadedOwner = entries.find((e) => ctx.hasLoaded?.(e.name));
        if (loadedOwner) {
          const noteBody = bodyFileUnreadable(op, ctx);
          return noteBody ? { action: 'note', reason: 'body-unreadable', skill: loadedOwner.name } : { action: 'allow', reason: 'loaded', skill: loadedOwner.name, op: true };
        }
        if (ctx.loadUnreadable?.()) return { action: 'note', reason: 'load-log-unreadable', skill: entries[0].name };
        return {
          action: level,
          reason: 'skill-not-loaded',
          skill: entries[0].name,
          message: [
            `建 issue 被擋下：這個對話還沒載入負責建 issue 的 skill。${entries.map((e) => `${e.name}（${e.artifact}）`).join('、')}，載入其中一個即可。`,
            `先讀完它的 SKILL.md（或用 Skill 工具載入），再重新建 issue。`,
            table(),
          ].join('\n'),
        };
      });
    }
  }

  if (EDIT_TOOLS.has(tool) && ctx.role !== 'worker') {
    const file = input.file_path ?? input.notebook_path;
    if (typeof file !== 'string' || !ctx.isCodeFile?.(file)) return [{ action: 'allow' }];
    return [
      {
        action: level,
        reason: 'controller-edits-code',
        message: [
          '修改被擋下：沒有工作對話標記的對話是主控，主控不得自己改程式碼（受版本控制且不屬於文件類的檔案）。',
          `這次修改的檔案是 ${file}。請把工作派給工作對話，並照對照表寫明該用的 skill。`,
          table(),
        ].join('\n'),
      },
    ];
  }
  return [{ action: 'allow' }];
}

/** 建 issue 的內文用 --body-file 傳入、而且讀不到時為 true。讀不到不影響判斷，只留紀錄。 */
function bodyFileUnreadable(op, ctx) {
  if (!/(?:^|\s)(?:--body-file|-F)(?:=|\s)/.test(op.text)) return false;
  return commentBodyHead(op.text, { cwd: op.cwd, readFile: ctx.readFile, heredoc: op.heredoc, written: op.written }) === null;
}

/** 單一結果版：回傳最嚴重的一筆。 */
export const decideArtifact = (event, map, ctx = {}) => worstResult(decideArtifacts(event, map, ctx));

export { baseRecord };
