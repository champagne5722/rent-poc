// 檢查點閘門的函式（#315）：寫留言、關票、開 PR，加圖的檔案。規格是 #298。
// 不依賴 Claude Code：輸入事件、對照表與載入狀態，輸出決策。檢查點的設定放在對照表的 `checkpoints` 欄位。
import path from 'node:path';
import { findOperations, findOperationsOrWhole } from './command-ops.mjs';
import { hasCommentOperation, interactiveWithoutBody, isGhStatement, operationBody, skipTargets, startsWithMarker } from './comment-lib.mjs';
import { AUTO_MERGE_REQUIRED, parseMergeTarget } from './merge-check.mjs';
import { isEnforced } from './lib.mjs';
import { globToRegex } from './protected-files.mjs';
import { checkMergeForm } from './merge-form.mjs';
import { PREFIX_WORDS } from './shell-text.mjs';

const START = '(?:^|[;&|(\\n])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*gh\\b';
const GH_ISSUE_CLOSE = new RegExp(`${START}[^;&|\\n]*?\\bissue\\s+close\\b`);
const GH_PR_CREATE = new RegExp(`${START}[^;&|\\n]*?\\bpr\\s+create\\b`);
// 合併的偵測另外認區塊前綴（do、then、else、if、while、time 等，詞表取自 shell-text 的 PREFIX_WORDS）：
// `for … do gh pr merge …; done`、`if …; then gh pr merge …; fi` 的合併陳述以前綴開頭（#1364）。其他種類的偵測不變。
const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\!]/g, '\\$&');
const LEADERS = `(?:(?:${[...PREFIX_WORDS].map(escapeRe).join('|')})\\s+)*`;
const BEFORE_GH = `(?:^|[;&|(\\n])\\s*${LEADERS}(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*`;
const GH_PR_MERGE = new RegExp(`${BEFORE_GH}gh\\b[^;&|\\n]*?\\bpr\\s+merge\\b(?![^;&|\\n]*--disable-auto)`);
const API_MERGE_WRITES = /(?:-X\s*PUT|--method[\s=]PUT)/i;
const GH_API_MERGE = new RegExp(`${BEFORE_GH}gh\\s+api\\b([^;&|\\n]*)`);
const GH_API = new RegExp(`(?:^|[;&|(\\n])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*gh\\s+api\\b([^;&|\\n]*)`);
const WRITES = /(?:-X\s*(?:POST|PATCH)|--method[\s=](?:POST|PATCH)|\s-[fF]\s|\s--(?:field|raw-field)[\s=]|\s--input\s)/i;
const REPO = '\\/?repos\\/[^\\s/"\']+\\/[^\\s/"\']+';
const END = '(?=$|[\\s"\'])';
const LEAD = '(?:^|[\\s"\'])';
const API_PULLS = new RegExp(`${LEAD}${REPO}\\/pulls${END}`);
const API_MERGE = new RegExp(`${LEAD}${REPO}\\/pulls\\/(?:\\d+|\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?)\\/merge${END}`);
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

/**
 * 第 2 輪以前的合併偵測（正規式）。只留給測試：「原本偵測得到的寫法不得變成偵測不到」用它當前提。
 * 它會把多行 commit 訊息裡剛好以 gh pr merge 開頭的一行當成合併，所以不再用在閘門。
 */
export function legacyDetectsMerge(command) {
  const c = stripHeredocs(String(command));
  if (GH_PR_MERGE.test(c)) return true;
  const mergeApi = c.match(GH_API_MERGE)?.[1];
  return mergeApi !== undefined && API_MERGE_WRITES.test(` ${mergeApi}`) && API_MERGE.test(mergeApi);
}

/** 命令的種類：'comment'、'close'、'pr'、'merge'，或 null。 */
export function detectCheckpoint(command) {
  if (typeof command !== 'string') return null;
  const c = stripHeredocs(command);
  if (hasCommentOperation(command)) return 'comment';
  if (GH_ISSUE_CLOSE.test(c)) return 'close';
  if (GH_PR_CREATE.test(c)) return 'pr';
  // 合併：用 shellWords 看實際執行的程式與參數（merge-form.mjs），不用正規式比對整段文字（#1364 第 3 輪）。
  // 准許的寫法與不准許的寫法都算合併（不准許的由 S2-10 的寫法檢查擋下）。只是文字提到合併的指令不算。
  if (checkMergeForm(c).kind !== 'none') return 'merge';
  const api = c.match(GH_API)?.[1];
  if (api !== undefined && WRITES.test(` ${api}`)) {
    if (API_PULLS.test(api)) return 'pr';
    if (API_ISSUE.test(api) && /state=closed?\b/.test(api)) return 'close';
  }
  return null;
}

/**
 * 取出留言（或建 issue）內文的開頭（預設只回傳開頭的 120 字，用來比對階段標記）。limit 設成 Infinity 時取全文（#665）。
 * 讀不到時回傳 null。readFile 可注入，單元測試不碰真實檔案。讀法在 comment-lib.mjs 的 operationBody。
 */
export function commentBodyHead(command, { cwd = process.cwd(), readFile, heredoc, written = null, limit = 120, vars = null, piped = null, cache = null } = {}) {
  // 沒有傳 heredoc 時，command 是整個指令：找出送出內文的 gh 陳述，前面的 cd、寫檔與變數一起算
  const op = heredoc === undefined ? findOperations(command, (t) => (isGhStatement(t) ? 'gh' : null), { cwd, readFile })[0] : { text: command, cwd, written, vars, heredoc, piped, cache };
  if (!op) return null;
  const body = operationBody(op, { readFile });
  return body === null ? null : body.replace(/^\uFEFF/, '').trimStart().slice(0, limit);
}

/** 留言開頭的標記屬於哪個階段。回傳 { kind: 'stage'|'skip'|'none', stage, skipTargets }。 */
export function classifyComment(head, comments) {
  if (typeof head !== 'string') return { kind: 'none' };
  const targets = skipTargets(head);
  if (targets) return { kind: 'skip', skipTargets: targets };
  const stage = (comments?.stages ?? []).find((s) => startsWithMarker(head, s.marker));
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

const UNREADABLE_MESSAGE = [
  '留言被擋下：檢查程式讀不到這則留言的內文，無從判斷是不是階段留言。',
  '常見原因：內文或檔案路徑是別處指定的變數、檔案不存在、內文是其他指令的輸出，或檔案在同一個指令裡被 cp、mv、sed -i 等改寫過（內容不明），或內文在 if、case、while、for 區塊裡指定或寫入、區塊結束之後才送出。',
  '補法：寫檔與送出分成兩個指令（區塊裡決定內文時也一樣：區塊結束後的指令改用固定路徑的檔案）。先把內文寫進檔案，再用固定的路徑送出，例如 `gh issue comment <票號> --body-file /tmp/note.md`。',
  '`gh pr comment` 與 `gh pr review` 同樣用 `--body-file`，`gh api` 用 `-F body=@<檔案>`。',
  '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。',
].join('\n');

const SEVERITY = { allow: 0, note: 1, warn: 2, block: 3 };
const worst = (results) => {
  const w = results.reduce((m, r) => (SEVERITY[r.action] > SEVERITY[m.action] ? r : m), { action: 'allow' });
  return w.action === 'allow' ? { action: 'allow' } : w;
};

/**
 * 判斷一次工具呼叫。一個指令含多個操作（留言、關票、開 PR）時，各回傳一筆結果（#372）。
 * ctx：{ hasLoaded(skill), loadUnreadable(), readFile, written }。written 只有試跑用（前面指令寫過的檔案）。
 * 對照表的 enforce 是 true 時，違規回傳 action: 'block'。不是 true 時，同樣情況回傳 'warn'（只記錄，不擋下）。
 * 留言的內文讀不到時，無從判斷是不是階段留言，照違規處理（#1270），reason 是 body-unreadable。
 * 沒有違規但值得記錄的情況（沒有標記的留言、略過階段、載入紀錄讀不到）回傳 action: 'note'，一律放行。
 * 放行的操作回傳 { action: 'allow', op: true, checkpoint, reason: 'loaded' }，閘門把它也寫成一筆紀錄。
 */
export function decideCheckpoints(event, map, ctx = {}) {
  const cp = map?.checkpoints;
  if (!map || !cp) return [{ action: 'allow' }];
  const tool = event?.tool_name;
  const input = event?.tool_input ?? {};
  const level = isEnforced(map) ? 'block' : 'warn';
  const hasAny = (owners) => owners.some((o) => ctx.hasLoaded?.(o));
  const okLoaded = (checkpoint, extra = {}) => ({ action: 'allow', op: true, checkpoint, reason: 'loaded', ...extra });
  const need = (checkpoint, owners, what, extra = {}) => {
    if (ctx.loadUnreadable?.()) return { action: 'note', reason: 'load-log-unreadable', checkpoint, skill: owners[0], ...extra };
    return {
      action: level,
      reason: 'skill-not-loaded',
      checkpoint,
      skill: owners[0],
      message: [`${what}被擋下：這個對話還沒載入 ${list(owners)}（任一個即可）。`, '先用 Skill 工具載入，照它的流程做，再重新執行。', '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。載入後必須整個指令重做。', table(cp)].join('\n'),
      ...extra,
    };
  };

  // 合併前查 PR 的檢查（#453）。查不到時放行並記 ci-unknown。
  const decideMerge = (op) => {
    // 一般合併：CI 必須全部跑完且沒有失敗。
    // 自動合併（--auto）：GitHub 只等必要檢查。必要檢查含 `check`（彙整全部測試），而且還沒有失敗時放行，由 GitHub 等 CI 跑完才合併。
    // 必要檢查沒有 `check`，或查不到必要檢查時，照一般合併判斷。
    const auto = parseMergeTarget(op.text).auto;
    let r;
    try {
      r = ctx.mergeChecks ? ctx.mergeChecks(op) : { status: 'unknown', error: 'no-checker' };
    } catch (e) {
      r = { status: 'unknown', error: String(e?.message ?? e).slice(0, 80) };
    }
    if (r?.status === 'complete') return okLoaded('merge', { reason: 'ci-complete' });
    if (r?.status !== 'incomplete') return { action: 'note', reason: 'ci-unknown', checkpoint: 'merge' };
    if (auto && !r.failed?.length && Array.isArray(r.required) && r.required.includes(AUTO_MERGE_REQUIRED)) {
      return okLoaded('merge', { reason: 'auto-waits-required' });
    }
    const lines = [];
    if (r.failed?.length) lines.push(`失敗：${list(r.failed)}`);
    if (r.pending?.length) lines.push(`還在跑或排隊：${list(r.pending)}`);
    return {
      action: level,
      reason: 'ci-incomplete',
      checkpoint: 'merge',
      message: ['合併被擋下：這個 PR 的 CI 還沒全部通過。', ...lines, auto ? `自動合併（--auto）只等必要檢查。已有檢查失敗，或必要檢查沒有 \`${AUTO_MERGE_REQUIRED}\` 時不放行。修好失敗，或等 CI 全部跑完且沒有失敗後，再重新合併。` : '等這些檢查完成且沒有失敗後，再重新合併。', '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。'].join('\n'),
    };
  };

  const decideOp = (op) => {
    const kind = op.kind;
    if (kind === 'close') {
      const owners = cp.close?.owners ?? [];
      return owners.length === 0 || hasAny(owners) ? okLoaded('close') : need('close', owners, '關票');
    }
    if (kind === 'merge') return decideMerge(op);
    if (kind === 'pr') {
      const owners = cp.pr?.owners ?? [];
      return owners.length === 0 || hasAny(owners) ? okLoaded('pr') : need('pr', owners, '開 PR');
    }
    const head = commentBodyHead(op.text, { cwd: op.cwd, readFile: ctx.readFile, heredoc: op.heredoc, written: op.written, vars: op.vars, piped: op.piped, cache: op.cache });
    if (head === null && interactiveWithoutBody(op.text)) return { action: 'note', reason: 'body-interactive', checkpoint: 'comment' };
    if (head === null) return { action: level, reason: 'body-unreadable', checkpoint: 'comment', message: UNREADABLE_MESSAGE };
    const c = classifyComment(head, cp.comment);
    if (c.kind === 'none') return { action: 'note', reason: 'no-stage-marker', checkpoint: 'comment' };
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
    return hasAny(c.stage.owners) ? okLoaded('comment', { stage: c.stage.name }) : need('comment', c.stage.owners, `階段「${c.stage.name}」的結論留言`, { stage: c.stage.name });
  };

  if (tool === 'Bash') {
    if (typeof input.command !== 'string') return [{ action: 'allow' }];
    const cwd = event.cwd || process.cwd();
    const ops = findOperationsOrWhole(input.command, detectCheckpoint, { cwd, readFile: ctx.readFile, written: ctx.written });
    return ops.length === 0 ? [{ action: 'allow' }] : ops.map(decideOp);
  }

  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const owner = cp.diagram?.owner;
    const file = input.file_path ?? input.notebook_path;
    if (!owner || typeof file !== 'string' || ctx.hasLoaded?.(owner)) return [{ action: 'allow' }];
    if (!isOwnedFile(file, map, owner, event.cwd || process.cwd())) return [{ action: 'allow' }];
    if (ctx.loadUnreadable?.()) return [{ action: 'note', reason: 'load-log-unreadable', checkpoint: 'diagram', skill: owner }];
    return [
      {
        action: level,
        reason: 'skill-not-loaded',
        checkpoint: 'diagram',
        skill: owner,
        message: [`修改被擋下：${file} 是圖的來源檔或匯出檔，這個對話還沒載入 ${owner}。`, `先用 Skill 工具載入 ${owner}，照它的流程畫圖與匯出，再重新修改。`, cp.diagram?.note ?? ''].join('\n'),
      },
    ];
  }
  return [{ action: 'allow' }];
}

/** 單一結果版：回傳最嚴重的一筆。 */
export const decideCheckpoint = (event, map, ctx = {}) => worst(decideCheckpoints(event, map, ctx));
