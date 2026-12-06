// R-01（#670）：引用 Matt 的 skill 檔之前必須讀過全文。規格 #658。
// 這個檔放三件事：認出 Matt 的檔與讀取是不是全文、寫「matt-read」紀錄、R-01 的判斷函式。
// 不依賴 Claude Code：輸入事件與紀錄，輸出判斷。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, isFullRead, loadLogPath } from './lib.mjs';

export { isFullRead };

export const CHECK_ID = 'R-01';
export const REASON_OK = 'matt-file-read-in-full';
export const REASON_MISSING = 'matt-file-not-read-in-full';

// 外掛資料夾的路徑：.../mattpocock-skills/<版本>/skills/[<分類>/]<skill 名稱>/<檔名>.md
const MATT_PATH = /\/mattpocock-skills\/[^/]+\/skills\/(?:[^/]+\/)?([^/]+)\/([^/]+\.md)$/;

/** Matt 的檔的識別字：`<skill 名稱>/<檔名>`。不是 Matt 的檔時回傳 null。 */
export function mattFileKey(filePath) {
  const m = typeof filePath === 'string' ? filePath.match(MATT_PATH) : null;
  return m ? `${m[1]}/${m[2]}` : null;
}

/** 對照表裡有包裝 skill 的名稱。 */
export const wrapperNames = (map) => (map?.skills ?? []).filter((e) => e.wrapperMd).map((e) => e.name);

/** 找出外掛裡每個 skill 的 .md 檔。回傳 Map：skill 名稱到檔名的集合。外掛不存在時是空的 Map。 */
export function mattSkillFiles(home = os.homedir()) {
  const out = new Map();
  const subdirs = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name));
    } catch {
      return [];
    }
  };
  const mdFiles = (d) => {
    try {
      return fs.readdirSync(d).filter((f) => f.endsWith('.md'));
    } catch {
      return [];
    }
  };
  for (const kind of ['cache', 'synced']) {
    for (const market of subdirs(path.join(home, '.claude', 'plugins', kind))) {
      for (const version of subdirs(path.join(market, 'mattpocock-skills'))) {
        for (const a of subdirs(path.join(version, 'skills'))) {
          const candidates = fs.existsSync(path.join(a, 'SKILL.md')) ? [a] : subdirs(a);
          for (const dir of candidates) {
            const files = mdFiles(dir);
            if (!files.includes('SKILL.md')) continue;
            const name = path.basename(dir);
            out.set(name, new Set([...(out.get(name) ?? []), ...files]));
          }
        }
      }
    }
  }
  return out;
}

/** 留言內文裡提到的 Matt 的檔，回傳識別字的陣列。專案自己的 `.claude/skills/` 底下的檔不算。 */
export function mentionedMattFiles(text, files) {
  const found = new Set();
  if (typeof text !== 'string' || files.size === 0) return [];
  const re = /([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+\.md)(?![A-Za-z0-9_.-])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 16), m.index);
    if (/\.claude\/skills\/$/.test(before)) continue;
    if (files.get(m[1])?.has(m[2])) found.add(`${m[1]}/${m[2]}`);
  }
  return [...found];
}

/**
 * 從 PostToolUse 事件取出「讀了 Matt 的檔」的紀錄欄位：Read 任何 Matt 的 .md 檔，或用 Skill 工具載入外掛的 skill。
 * `wrapperNames` 是有包裝 skill 的名稱（Skill 工具載入的是專案的包裝檔，不是 Matt 的原檔）。
 */
export function extractMattRead(event, { wrapperNames = [], files = new Map() } = {}) {
  const tool = event?.tool_name;
  const input = event?.tool_input ?? {};
  if (tool === 'Read') {
    const key = mattFileKey(input.file_path);
    return key ? { key, via: 'read', path: input.file_path, full: isFullRead(event) } : null;
  }
  if (tool === 'Skill' && typeof input.skill === 'string') {
    const [prefix, name] = input.skill.includes(':') ? [input.skill.split(':')[0], input.skill.split(':').pop()] : [null, input.skill];
    if (wrapperNames.includes(name)) return null;
    if (prefix === 'mattpocock-skills' || (prefix === null && files.has(name))) return { key: `${name}/SKILL.md`, via: 'skill-tool', path: null, full: true };
  }
  return null;
}

/** 使用者用斜線指令啟動 skill（呼叫端必須先確認是使用者親自送出的提示）。只代表 SKILL.md。 */
export function extractMattSlash(prompt, files) {
  if (typeof prompt !== 'string') return null;
  const stripped = prompt.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const m = stripped.match(/^\s*\/([\w:.-]+)(?=\s|$)/) || stripped.match(/^\s*<command-message>[^<]*<\/command-message>\s*<command-name>\/([\w:.-]+)<\/command-name>/);
  if (!m) return null;
  const [prefix, name] = m[1].includes(':') ? [m[1].split(':')[0], m[1].split(':').pop()] : [null, m[1]];
  if (prefix !== null && prefix !== 'mattpocock-skills') return null;
  return files.has(name) ? { key: `${name}/SKILL.md`, via: 'slash-command', path: null, full: true } : null;
}

/** 寫一筆 matt-read 紀錄，放在載入紀錄的同一份檔案。 */
export function recordMattRead(logDir, event, fields) {
  appendRecord(loadLogPath(logDir, event?.session_id), { ...baseRecord('matt-read', event), ...fields });
}

/** 發出者自己讀過全文的檔的識別字集合。紀錄的來源與載入紀錄相同（含 worktree 共用的資料夾）。 */
export function fullyReadKeys(logDir, event) {
  const agent = event?.agent_id || null;
  const keys = new Set();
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
        if (r.type === 'matt-read' && r.full === true && (r.agent_id || null) === agent) keys.add(r.key);
      } catch {
        // 壞掉的一行略過
      }
    }
  }
  return { keys, unreadable };
}

/** 留言的全文：指令本身、heredoc 內文，與 --body-file 指向的檔案。讀不到檔案時只用指令本身。 */
export function commentTexts(command, { cwd = process.cwd(), readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  let ops;
  try {
    ops = findOperations(command, detectCheckpoint, { cwd });
  } catch {
    ops = detectCheckpoint(command) === 'comment' ? [{ kind: 'comment', text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
  return ops
    .filter((op) => op.kind === 'comment')
    .map((op) => {
      const parts = [op.text, op.heredoc ?? ''];
      const file = op.text.match(/(?:^|\s)(?:--body-file|-F)(?:=|\s+)(\S+)/);
      if (file && file[1] !== '-') {
        const target = path.resolve(op.cwd ?? cwd, file[1].replace(/^["']|["']$/g, ''));
        if (op.written?.has(target)) parts.push(op.written.get(target));
        else {
          try {
            parts.push(readFile(target));
          } catch {
            // 讀不到就只看指令本身
          }
        }
      }
      return parts.join('\n');
    });
}

/** 這個事件是不是可能含留言（呼叫端用它決定要不要跑 R-01，避免每個 Bash 指令都留一筆紀錄）。 */
export const isCommentCommand = (event) => event?.tool_name === 'Bash' && typeof event?.tool_input?.command === 'string' && detectCheckpoint(event.tool_input.command) === 'comment';

/** R-01 的判斷函式：{ id, evaluate }，與 runCheck、trial-run 收的檢查相同。 */
const check = {
  id: CHECK_ID,
  evaluate(event, ctx) {
    if (!isCommentCommand(event)) return { violation: false, reason: 'not-a-comment' };
    const home = ctx?.env?.SKILL_FLOW_HOME || os.homedir();
    const files = mattSkillFiles(home);
    const mentioned = new Set();
    for (const text of commentTexts(event.tool_input.command, { cwd: event.cwd || process.cwd() })) for (const k of mentionedMattFiles(text, files)) mentioned.add(k);
    if (mentioned.size === 0) return { violation: false, reason: 'no-matt-file-mentioned' };
    const { keys, unreadable } = fullyReadKeys(ctx.logDir, event);
    if (unreadable) return { violation: false, reason: 'load-log-unreadable' };
    const missing = [...mentioned].filter((k) => !keys.has(k));
    if (missing.length === 0) return { violation: false, reason: REASON_OK };
    return {
      violation: true,
      reason: REASON_MISSING,
      message: [
        `留言被擋下：留言提到 Matt 的檔，但這個對話還沒讀過它們的全文。缺：${missing.join('、')}。`,
        '補法：用 Read 工具讀每個缺的檔，從頭讀到尾，不帶 offset 與 limit。使用者用斜線指令啟動那個 skill，也算讀過 SKILL.md 的全文。',
        '用 cat、head、sed 讀片段，或 Read 只讀一部分，都不算。',
        '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。讀完後必須整個指令重做。',
      ].join('\n'),
    };
  },
};

export default check;
