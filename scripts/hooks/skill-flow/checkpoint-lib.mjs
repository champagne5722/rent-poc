// 檢查點閘門的函式（#315）：寫留言、關票、開 PR，加圖的檔案。規格是 #298。
// 不依賴 Claude Code：輸入事件、對照表與載入狀態，輸出決策。檢查點的設定放在對照表的 `checkpoints` 欄位。
import fs from 'node:fs';
import path from 'node:path';
import { isEnforced } from './lib.mjs';
import { globToRegex } from './protected-files.mjs';

const START = '(?:^|[;&|(\\n])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*gh\\b';
const GH_ISSUE_COMMENT = new RegExp(`${START}[^;&|\\n]*?\\bissue\\s+comment\\b`);
const GH_ISSUE_CLOSE = new RegExp(`${START}[^;&|\\n]*?\\bissue\\s+close\\b`);
const GH_PR_CREATE = new RegExp(`${START}[^;&|\\n]*?\\bpr\\s+create\\b`);
const GH_API = new RegExp(`(?:^|[;&|(\\n])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*gh\\s+api\\b([^;&|\\n]*)`);
const WRITES = /(?:-X\s*(?:POST|PATCH)|--method[\s=](?:POST|PATCH)|\s-[fF]\s|\s--(?:field|raw-field)[\s=]|\s--input\s)/i;
const REPO = '\\/?repos\\/[^\\s/"\']+\\/[^\\s/"\']+';
const END = '(?=$|[\\s"\'])';
const LEAD = '(?:^|[\\s"\'])';
const API_COMMENT = new RegExp(`${LEAD}${REPO}\\/issues\\/\\d+\\/comments${END}`);
const API_PULLS = new RegExp(`${LEAD}${REPO}\\/pulls${END}`);
const API_ISSUE = new RegExp(`${LEAD}${REPO}\\/issues\\/\\d+${END}`);

/** 刪掉 heredoc 的內文，避免留言內文裡剛好以 `gh ...` 開頭的行被當成指令。 */
export function stripHeredocs(command) {
  const out = [];
  let tag = null;
  for (const line of String(command).split('\n')) {
    if (tag) {
      if (line.trim() === tag) tag = null;
      continue;
    }
    out.push(line);
    const m = line.match(/<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/);
    if (m) tag = m[1];
  }
  return out.join('\n');
}

/** 命令的種類：'comment'、'close'、'pr'，或 null。 */
export function detectCheckpoint(command) {
  if (typeof command !== 'string') return null;
  const c = stripHeredocs(command);
  if (GH_ISSUE_COMMENT.test(c)) return 'comment';
  if (GH_ISSUE_CLOSE.test(c)) return 'close';
  if (GH_PR_CREATE.test(c)) return 'pr';
  const api = c.match(GH_API)?.[1];
  if (api !== undefined && WRITES.test(` ${api}`)) {
    if (API_COMMENT.test(api)) return 'comment';
    if (API_PULLS.test(api)) return 'pr';
    if (API_ISSUE.test(api) && /state=closed?\b/.test(api)) return 'close';
  }
  return null;
}

/** 去掉開頭的引號與 `$(cat <<'EOF'` 這類包裝，取出內文開頭。 */
function bodyHead(rest) {
  let s = rest.replace(/^["']/, '');
  s = s.replace(/^\$\(\s*cat\s*<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?[^\n]*\n?/, '');
  return s.trimStart().slice(0, 120);
}

/**
 * 取出留言內文的開頭（只回傳開頭的一小段，用來比對階段標記）。
 * 讀不到時回傳 null。readFile 可注入，單元測試不碰真實檔案。
 */
export function commentBodyHead(command, { cwd = process.cwd(), readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  const inline = command.match(/(?:^|\s)(?:--body|-b)(?:=|\s+)([\s\S]*)/) ?? command.match(/(?:^|\s)(?:-f|-F|--field|--raw-field)\s+body=([\s\S]*)/);
  if (inline) return bodyHead(inline[1]);
  const file = command.match(/(?:^|\s)(?:--body-file|-F)(?:=|\s+)(\S+)([\s\S]*)/);
  if (!file) return null;
  if (file[1] === '-') {
    const doc = file[2].match(/<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?[^\n]*\n([\s\S]*)/);
    return doc ? doc[1].trimStart().slice(0, 120) : null;
  }
  try {
    return readFile(path.resolve(cwd, file[1].replace(/^["']|["']$/g, ''))).trimStart().slice(0, 120);
  } catch {
    return null;
  }
}

/** 留言開頭的標記屬於哪個階段。回傳 { kind: 'stage'|'skip'|'none', stage, skipTargets }。 */
export function classifyComment(head, comments) {
  if (typeof head !== 'string') return { kind: 'none' };
  const skip = head.match(/^【略過[:：]\s*([^】]+)】/);
  if (skip) return { kind: 'skip', skipTargets: skip[1].split(/[、,，\s]+/).filter(Boolean) };
  const stage = (comments?.stages ?? []).find((s) => head.startsWith(s.marker));
  return stage ? { kind: 'stage', stage } : { kind: 'none' };
}

const list = (names) => names.join('、');

function table(cp) {
  const rows = (cp?.comment?.stages ?? []).map(
    (s) => `- ${s.marker}：階段「${s.name}」，需要載入 ${list(s.owners)} 其中之一${s.skippable ? '（方向已確定時得略過）' : ''}`,
  );
  return [
    '階段標記：',
    ...rows,
    `略過標記：${cp?.comment?.skipMarker ?? ''}。${cp?.comment?.skipNote ?? ''}`,
    `關票需要載入其中之一：${list(cp?.close?.owners ?? [])}`,
    `開 PR 需要載入：${list(cp?.pr?.owners ?? [])}`,
  ].join('\n');
}

/** 檔案是否符合對照表裡由指定 skill 負責的受保護檔案樣式（相對路徑，或絕對路徑的任一層後綴）。 */
export function isOwnedFile(file, map, owner, cwd = process.cwd()) {
  const globs = (map?.protectedFiles ?? []).filter((p) => p.owner === owner).flatMap((p) => p.globs);
  const abs = path.resolve(cwd, file);
  const rel = path.relative(cwd, abs);
  return globs.some((g) => (!rel.startsWith('..') && globToRegex(g).test(rel)) || globToRegex(`**/${g}`).test(abs.replace(/^\/+/, '')));
}

/**
 * 判斷一次工具呼叫。
 * ctx：{ hasLoaded(skill), readFile }。
 * 對照表的 enforce 是 true 時，違規回傳 action: 'block'。不是 true 時，同樣情況回傳 'warn'（只記錄，不擋下）。
 * 沒有違規但值得記錄的情況（沒有標記的留言、略過階段）回傳 action: 'note'，一律放行。
 */
export function decideCheckpoint(event, map, ctx = {}) {
  const cp = map?.checkpoints;
  if (!map || !cp) return { action: 'allow' };
  const tool = event?.tool_name;
  const input = event?.tool_input ?? {};
  const level = isEnforced(map) ? 'block' : 'warn';
  const hasAny = (owners) => owners.some((o) => ctx.hasLoaded?.(o));
  const need = (checkpoint, owners, what, extra = {}) => ({
    action: level,
    reason: 'skill-not-loaded',
    checkpoint,
    skill: owners[0],
    message: [`${what}被擋下：這個對話還沒載入 ${list(owners)}（任一個即可）。`, '先用 Skill 工具載入，照它的流程做，再重新執行。', table(cp)].join('\n'),
    ...extra,
  });

  if (tool === 'Bash') {
    const kind = detectCheckpoint(input.command);
    if (kind === 'close') {
      const owners = cp.close?.owners ?? [];
      return owners.length === 0 || hasAny(owners) ? { action: 'allow' } : need('close', owners, '關票');
    }
    if (kind === 'pr') {
      const owners = cp.pr?.owners ?? [];
      return owners.length === 0 || hasAny(owners) ? { action: 'allow' } : need('pr', owners, '開 PR');
    }
    if (kind === 'comment') {
      const head = commentBodyHead(input.command, { cwd: event.cwd || process.cwd(), readFile: ctx.readFile });
      const c = classifyComment(head, cp.comment);
      if (c.kind === 'none') return { action: 'note', reason: head === null ? 'body-unreadable' : 'no-stage-marker', checkpoint: 'comment' };
      if (c.kind === 'skip') {
        const bad = c.skipTargets.filter((t) => !(cp.comment.stages ?? []).some((s) => s.name === t && s.skippable));
        if (bad.length === 0) return { action: 'note', reason: 'stage-skipped', checkpoint: 'comment', stage: c.skipTargets.join('、') };
        return {
          action: level,
          reason: 'stage-not-skippable',
          checkpoint: 'comment',
          stage: bad.join('、'),
          message: [`留言被擋下：階段「${bad.join('、')}」不在可略過的清單內。只有方向已確定時的套框架與對打收斂得略過。`, table(cp)].join('\n'),
        };
      }
      return hasAny(c.stage.owners) ? { action: 'allow' } : need('comment', c.stage.owners, `階段「${c.stage.name}」的結論留言`, { stage: c.stage.name });
    }
    return { action: 'allow' };
  }

  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const owner = cp.diagram?.owner;
    const file = input.file_path ?? input.notebook_path;
    if (!owner || typeof file !== 'string' || ctx.hasLoaded?.(owner)) return { action: 'allow' };
    if (!isOwnedFile(file, map, owner, event.cwd || process.cwd())) return { action: 'allow' };
    return {
      action: level,
      reason: 'skill-not-loaded',
      checkpoint: 'diagram',
      skill: owner,
      message: [`修改被擋下：${file} 是圖的來源檔或匯出檔，這個對話還沒載入 ${owner}。`, `先用 Skill 工具載入 ${owner}，照它的流程畫圖與匯出，再重新修改。`, cp.diagram?.note ?? ''].join('\n'),
    };
  }
  return { action: 'allow' };
}
