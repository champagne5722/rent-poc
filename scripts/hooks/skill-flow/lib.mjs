// skill-flow 的共用函式（#302）：對照表、SKILL.md 位置解析、派工閘門判斷、載入紀錄。
// 規格是 #298。這些函式不依賴 Claude Code，輸入事件、輸出決策，用固定事件樣本就能測。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_MAP_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skill-map.json');

/** 讀對照表。回傳 { map, error }。讀不到或格式錯誤時 map 是 null，error 是原因，呼叫端放行並記錄。 */
export function loadMapChecked(mapPath = DEFAULT_MAP_PATH) {
  try {
    const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    if (!map || !Array.isArray(map.skills)) return { map: null, error: '對照表格式錯誤：缺少 skills 陣列' };
    return { map, error: null };
  } catch (e) {
    return { map: null, error: `對照表讀取失敗：${e?.message ?? e}` };
  }
}

export const loadMap = (mapPath) => loadMapChecked(mapPath).map;

/** 對照表的總開關。只有明確的 true 才擋下。 */
export const isEnforced = (map) => map?.enforce === true;

const expandHome = (p, home) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);

/** 專案內的 skill 用相對路徑（例如 .claude/skills/x/SKILL.md），以專案根目錄為基準。 */
export const defaultRoot = (env = process.env) => env.SKILL_FLOW_ROOT || env.CLAUDE_PROJECT_DIR || process.cwd();
const isRelative = (p) => !(p.startsWith('/') || p === '~' || p.startsWith('~/'));

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 展開含 `*` 的路徑樣式（`*` 只代表單一層目錄名稱），回傳存在的檔案路徑，已排序。 */
export function resolveSkillMd(pattern, home = os.homedir(), root = defaultRoot()) {
  const expanded = isRelative(pattern) ? path.join(root, pattern) : expandHome(pattern, home);
  const parts = expanded.split('/');
  let bases = [parts[0] === '' ? '/' : parts[0]];
  for (const part of parts.slice(1)) {
    const next = [];
    for (const base of bases) {
      if (!part.includes('*')) {
        next.push(path.join(base, part));
        continue;
      }
      const re = new RegExp(`^${part.split('*').map(escapeRegex).join('[^/]*')}$`);
      let names = [];
      try {
        names = fs.readdirSync(base);
      } catch {
        names = [];
      }
      for (const name of names.sort()) if (re.test(name)) next.push(path.join(base, name));
    }
    bases = next;
  }
  return bases.filter((p) => fs.existsSync(p) && fs.statSync(p).isFile());
}

/** 把路徑樣式轉成正則。`~` 與家目錄視為相同。 */
export function patternToRegex(pattern, home) {
  const normalized = pattern.startsWith('~/') ? pattern.slice(2) : pattern;
  const body = normalized.split('*').map(escapeRegex).join('[^/\\s]+');
  const prefix = pattern.startsWith('~/') ? `(?:~/|${escapeRegex(home)}/)` : '';
  return new RegExp(`${prefix}${body}`);
}

/** 檔案路徑是否符合某個 skill 的 SKILL.md 樣式（整條路徑必須吻合）。 */
export function matchesSkillMd(filePath, entry, home = os.homedir()) {
  if (typeof filePath !== 'string') return false;
  const prefix = entry.skillMd.startsWith('~/') ? `(?:~/|${escapeRegex(home)}/)` : isRelative(entry.skillMd) ? '(?:.*/)?' : '';
  const normalized = entry.skillMd.startsWith('~/') ? entry.skillMd.slice(2) : entry.skillMd;
  const body = normalized.split('*').map(escapeRegex).join('[^/]+');
  return new RegExp(`^${prefix}${body}$`).test(filePath);
}

function entryTriggered(prompt, entry) {
  return (entry.triggers ?? []).some((t) => new RegExp(t, 'i').test(prompt));
}

/** 某個 skill 在對照表的判準（#373）。沒有判準或名稱不在表時回傳空字串。 */
export function criteriaBlock(map, name) {
  const criteria = map?.skills?.find((e) => e.name === name)?.criteria;
  if (!Array.isArray(criteria) || criteria.length === 0) return '';
  return [`判準（${name}）：`, ...criteria.map((c) => `- ${c}`)].join('\n');
}

export const TEMPLATE_PATH = 'scripts/hooks/skill-flow/dispatch-template.md';
export const MAP_PATH_HINT = 'scripts/hooks/skill-flow/skill-map.json';
export const NONE_HINT = '確實不需要 skill 時，寫「skill：none，理由」。';
/** 擋下訊息的字元上限（#385）。 */
export const MESSAGE_MAX = 1500;

/** 對照表所有 skill 的名稱，用頓號分隔。只有名稱，不含情境、產出物與位置。 */
export const skillNames = (map) => (map?.skills ?? []).map((e) => e.name).join('、');

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** 與輸入最接近的 skill 名稱（編輯距離，包含關係優先），最多 limit 個。 */
export function closestSkillNames(map, input, limit = 3) {
  const q = String(input ?? '').toLowerCase();
  return (map?.skills ?? [])
    .map((e) => {
      const n = e.name.toLowerCase();
      const contained = q && (n.includes(q) || q.includes(n));
      return { name: e.name, score: contained ? 0 : editDistance(q, n) };
    })
    .sort((x, y) => x.score - y.score)
    .slice(0, limit)
    .map((x) => x.name);
}

/** 縮到上限以內。超過時，從最後面的行開始整行刪除，保留前面的行。 */
export function capMessage(lines, max = MESSAGE_MAX) {
  const kept = [...lines].filter(Boolean);
  while (kept.join('\n').length > max && kept.length > 1) kept.pop();
  const text = kept.join('\n');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 某個 skill 的說明：名稱、SKILL.md 位置、判準。 */
export function skillBlock(map, name, home = os.homedir()) {
  const entry = map?.skills?.find((e) => e.name === name);
  if (!entry) return [];
  const found = resolveSkillMd(entry.skillMd, home);
  const where = found.length > 0 ? found[found.length - 1] : `找不到（樣式：${entry.skillMd}）`;
  return [`skill：${entry.name}`, `SKILL.md：${where}`, criteriaBlock(map, entry.name)].filter(Boolean);
}

/**
 * 擋下訊息的組合（#385）。只放修正這一次派工需要的內容。
 * head：說明缺什麼的行。skill：比對到的 skill 名稱。
 * 有 skill 時列 skill 的名稱、位置與判準。沒有時列所有 skill 的名稱，並指向對照表。
 * 最後固定放範本位置與 none 的寫法。判準放在最後，超過 1,500 字元時先被刪掉。
 */
export function dispatchMessage(map, { head, skill = null, input = null, listNames = false, home = os.homedir() }) {
  const known = skill && map?.skills?.some((e) => e.name === skill);
  const block = known ? skillBlock(map, skill, home) : [];
  const criteria = block.filter((l) => l.startsWith('判準（'));
  const lines = [...head];
  lines.push(...block.filter((l) => !l.startsWith('判準（')));
  if (listNames) {
    if (input) lines.push(`最接近：${closestSkillNames(map, input).join('、')}`);
    lines.push(`所有 skill 的名稱：${skillNames(map)}`, `名稱、情境與 SKILL.md 位置查對照表：${MAP_PATH_HINT}`);
  }
  lines.push(`範本在 ${TEMPLATE_PATH}。${NONE_HINT}`, ...criteria);
  return capMessage(lines);
}

/**
 * 判斷一次派工（Agent 或 Task 工具呼叫）。
 * 對照表的 enforce 是 true 時，違規回傳 action: 'block'。不是 true 時，同樣情況回傳 'warn'（只記錄，不擋下）。
 */
export function decideDispatch(event, map, { home = os.homedir() } = {}) {
  const tool = event?.tool_name;
  if (tool !== 'Agent' && tool !== 'Task') return { action: 'allow' };
  const prompt = event?.tool_input?.prompt;
  if (typeof prompt !== 'string' || !map) return { action: 'allow' };
  const level = isEnforced(map) ? 'block' : 'warn';
  const tilde = prompt.split(home).join('~');

  for (const entry of map.skills) {
    if (!entryTriggered(prompt, entry)) continue;
    const found = resolveSkillMd(entry.skillMd, home);
    if (found.length === 0) {
      return {
        action: level,
        reason: 'skill-md-not-found',
        skill: entry.name,
        message: dispatchMessage(map, {
          head: [`派工被擋下：對照表要求用 ${entry.name}，但找不到它的 SKILL.md（樣式 ${entry.skillMd}）。`, '不要派工。請把這件事回報給主控，確認外掛是否已安裝。'],
          skill: entry.name,
          home,
        }),
      };
    }
    const nameOk = new RegExp(`(^|[^A-Za-z0-9-])${escapeRegex(entry.name)}($|[^A-Za-z0-9-])`).test(prompt);
    const pathOk = patternToRegex(entry.skillMd, home).test(tilde) || found.some((f) => prompt.includes(f));
    if (nameOk && pathOk) continue;
    return {
      action: level,
      reason: 'missing-skill',
      skill: entry.name,
      message: dispatchMessage(map, {
        head: [
          `派工被擋下：這個派工屬於「${entry.scenario}」，指令必須同時寫明 skill 名稱「${entry.name}」與它的 SKILL.md 位置。`,
          `缺少：${[nameOk ? null : 'skill 名稱', pathOk ? null : 'SKILL.md 位置'].filter(Boolean).join('、')}。`,
          '派工指令只給輸入：skill 名稱、SKILL.md 位置、票號、完成條件。不要重寫做法。工人必須先讀那份 SKILL.md。',
        ],
        skill: entry.name,
        home,
      }),
    };
  }
  return { action: 'allow' };
}

/**
 * 這次 Read 是不是從頭讀到尾（#670）。
 * 帶 limit、或 offset 大於 1 的讀取不算。工具回報的行數少於總行數也不算（檔案太長被截斷）。
 */
export function isFullRead(event) {
  const input = event?.tool_input ?? {};
  const offset = input.offset;
  if (input.limit !== undefined && input.limit !== null) return false;
  if (offset !== undefined && offset !== null && Number(offset) > 1) return false;
  const file = event?.tool_response?.file;
  if (file && Number.isFinite(file.totalLines) && Number.isFinite(file.numLines) && file.numLines < file.totalLines) return false;
  if (file && Number.isFinite(file.startLine) && file.startLine > 1) return false;
  return true;
}

/**
 * 從 PostToolUse 事件取出「載入 skill」的紀錄。不是載入事件時回傳 null。
 * 讀取 SKILL.md（Read 工具）或用 Skill 工具載入，都算。
 */
export function extractLoad(event, map, { home = os.homedir() } = {}) {
  if (!map) return null;
  const tool = event?.tool_name;
  const input = event?.tool_input ?? {};
  for (const entry of map.skills) {
    if (tool === 'Read' && matchesSkillMd(input.file_path, entry, home)) {
      return { skill: entry.name, via: 'read', path: input.file_path, full: isFullRead(event) };
    }
    // 包裝 skill（#306）：讀它的檔案算載入了它包的 skill。
    if (tool === 'Read' && entry.wrapperMd && matchesSkillMd(input.file_path, { skillMd: entry.wrapperMd }, home)) {
      return { skill: entry.name, via: 'read', path: input.file_path, full: isFullRead(event) };
    }
    if (tool === 'Skill' && typeof input.skill === 'string') {
      const name = input.skill.includes(':') ? input.skill.split(':').pop() : input.skill;
      // 有包裝 skill 的，Skill 工具載入的是專案的包裝檔，不是 Matt 的全文（#670）。
      if (name === entry.name) return { skill: entry.name, via: 'skill-tool', path: null, full: !entry.wrapperMd };
    }
  }
  return null;
}

/**
 * 使用者用斜線指令啟動的 skill（#660）。提示以 /名稱 開頭，或是指令包裝的 <command-name>/名稱</command-name>。
 * 名稱得帶外掛前綴（plugin:skill）。回傳 { skill, via: 'slash-command', path: null }，對照表沒有該名稱時回傳 null。
 * 呼叫端必須先確認事件是使用者親自送出的提示，這裡只看文字。
 * 限制：hook 的 prompt 欄位實際收到原始斜線文字還是指令包裝，沒有查證，兩種寫法都認。
 */
export function extractSlashLoad(prompt, map) {
  if (!map || typeof prompt !== 'string') return null;
  const stripped = prompt.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const m = stripped.match(/^\s*\/([\w:.-]+)(?=\s|$)/) || stripped.match(/^\s*<command-message>[^<]*<\/command-message>\s*<command-name>\/([\w:.-]+)<\/command-name>/);
  if (!m) return null;
  const name = m[1].split(':').pop();
  const entry = map.skills.find((e) => e.name === name);
  return entry ? { skill: entry.name, via: 'slash-command', path: null, full: true } : null;
}

/**
 * 每筆紀錄共用的欄位。agent_id 與 agent_type 沒有時是 null。
 * event_keys 只記事件頂層的欄位名稱，不記內容（避免把提示全文寫進紀錄）。
 * 用途：用真實事件判斷 hook 能不能分辨主控與工人。
 */
export function baseRecord(type, event) {
  const isObj = event && typeof event === 'object' && !Array.isArray(event);
  return {
    type,
    ts: new Date().toISOString(),
    session_id: (isObj && event.session_id) || null,
    agent_id: (isObj && event.agent_id) || null,
    agent_type: (isObj && event.agent_type) || null,
    event_keys: isObj ? Object.keys(event).sort() : [],
  };
}

/** 載入紀錄的位置：每個對話一份 JSON Lines。 */
export function loadLogPath(logDir, sessionId) {
  const safe = String(sessionId ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join(logDir, `${safe}.jsonl`);
}

export const decisionLogPath = (logDir, sessionId) => loadLogPath(logDir, sessionId).replace(/\.jsonl$/, '.decisions.jsonl');
export const errorLogPath = (logDir) => path.join(logDir, 'errors.jsonl');

/** 追加一筆紀錄。 */
export function appendRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

/** 記一筆錯誤。記錄本身失敗時吞掉，hook 一律不得卡住對話。 */
export function logError(env, hook, event, error) {
  try {
    appendRecord(errorLogPath(defaultLogDir(env)), {
      ...baseRecord('error', event),
      hook,
      message: String(error?.message ?? error),
    });
  } catch {
    // 無處可記，放行
  }
}

/** 這個對話是否載入過某個 skill。產出物閘門（後續票）用它判斷。 */
export function hasLoaded(logDir, sessionId, skill) {
  try {
    return fs
      .readFileSync(loadLogPath(logDir, sessionId), 'utf8')
      .split('\n')
      .filter(Boolean)
      .some((line) => {
        const r = JSON.parse(line);
        return r.type === 'load' && r.skill === skill;
      });
  } catch {
    return false;
  }
}

export function defaultLogDir(env = process.env) {
  if (env.SKILL_FLOW_LOG_DIR) return env.SKILL_FLOW_LOG_DIR;
  return path.join(env.SKILL_FLOW_ROOT || env.CLAUDE_PROJECT_DIR || process.cwd(), '.claude', 'skill-flow-loads');
}

/** 讀標準輸入並解析 JSON。解析失敗時 event 是 null，error 是原因。 */
export async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  try {
    return { event: JSON.parse(Buffer.concat(chunks).toString('utf8')), error: null };
  } catch (e) {
    return { event: null, error: `事件不是合法 JSON：${e?.message ?? e}` };
  }
}
